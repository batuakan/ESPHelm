# CLAUDE.md: ESPHelm

Guidance for Claude Code when working in this repository. Read this fully before making changes. If something here conflicts with what you find in the code, **stop and flag it** rather than silently picking one.

## 1. What this project is

ESPHelm is an open-source ESP32 multifunction display (MFD) for sailing and boating, built on ESPHome with native SignalK support.

**Today:** the display is static. Its screens are defined in ESPHome YAML and compiled into the firmware. It subscribes to SignalK paths and renders them.

**This initiative:** make the display **configurable at runtime** without recompiling firmware. A user designs screens in a web editor hosted by a **SignalK server plugin (TypeScript)**. The ESP32 fetches that layout over the network, caches it, and renders it.

The editor should **look and feel like Tessera** (https://github.com/MaxGramser/homeassistant_espscreen): pick a device, see its pages side by side with live values, drag tiles from a searchable library onto a grid, open a tile drawer for settings, and press *Save & send*. No YAML for the end user.

## 2. Core design decision (do not re-litigate without asking)

ESPHome LVGL YAML is compiled in, so it can't be swapped at runtime. Therefore:

- **Firmware** contains a fixed **catalog of widget renderers** (C++ ESPHome external components: the core `esphelm_runtime` and one tile set, `esphelm_tiles_color`; ADR-0035). At runtime it parses a JSON layout and builds LVGL objects through the LVGL C API.
- **Plugin** stores layouts, serves them to devices, notifies devices of changes, and hosts the editor.
- New *widget types* require a firmware build. New *layouts, pages, tile placement, SignalK paths, units, labels, thresholds, themes* must **not**.

If you believe this design is wrong, say so with evidence and a proposed alternative. Do not quietly build a different one.

## 3. Architecture

```
SignalK server
 └─ signalk-esphelm plugin (TypeScript)
     ├─ Config store      JSON files under app.getDataDirPath()
     ├─ Editor API        /plugins/esphelm/api/...    (admin-only when SignalK security is on)
     │    CRUD /layouts, /devices ; GET /widgets (catalog)
     ├─ Device API        /signalk/v1/api/esphelm/... (approved read/write device token; ADR-0003)
     │    POST /devices/hello          device announces id/board/resolution/orientation/fw/capacity
     │    GET  /devices/:id/layout     ETag / If-None-Match, 304 when unchanged
     ├─ Editor web UI     React + Vite, served as a signalk-webapp
     └─ Change notifier   SignalK delta on plugins.esphelm.<deviceId>.version

ESP32 display (ESPHome)
 ├─ esphelm_runtime (new)   layout client + cache (NVS) + layout engine; the core (ADR-0035)
 ├─ esphelm_tiles_color     the colour tile set: the widget catalog of the colour displays
 ├─ esphelm_tiles_mono      the black-and-white tile set (reflective LCDs);
 │                          a firmware is built with exactly one tile set
 ├─ EspHomeSignalK          existing external component; subscriptions + PUT.
 │                          Needs a runtime listener API + thread-safety fixes (ADR-0004).
 │                          Fetched from GitHub (batuakan/ESPHomeSignalK, ref main) by the firmware YAMLs.
 └─ ESPTiles                existing; its maths ported into the chart tile (local checkout ../ESPTiles)
```

Devices authenticate with the token from ESPHomeSignalK's SignalK access request (approved in the SignalK admin UI with read/write permission). No anonymous device access. A server with SSL is reached over HTTPS and WSS, its certificate pinned on first use and a changed one refused until *Forget server* (ADR-0043; ESPHomeSignalK `tls:`, the runtime's clients through `server_tls.h`); boards without PSRAM set `tls: false`.

### Delivery flow
1. Boot, then load the cached layout from flash and render it immediately (must work offline).
2. Call `hello` (first contact registers the device as *pending* in the editor; the user adopts it).
3. `GET` layout with `If-None-Match`; on change, validate, persist, rebuild UI.
4. Listen for the `version` delta over the existing SignalK WebSocket to refetch quickly after an editor save.
   Firmware updates come the same way (ADR-0036): an admin presses *Update* in the editor, the plugin offers the image on `plugins.esphelm.<deviceId>.firmware`, the display downloads it once with its token, writes it through ESPHome's OTA backend (`ota: - platform: esphelm_runtime`, `firmware/ota.yaml`) and restarts; its next `hello` reports the new `fw.build`.
4a. After a layout is applied, values the display records are filled from the server's History API through the plugin (`GET …/devices/:id/history/:key`), when the hello response says `history: true`; only what the display hasn't recorded or recorded as gaps; angles averaged on the circle by the plugin from samples; asked again after the stream was down a minute or more (ADR-0049, ADR-0052).
4b. Forecast tiles (ADR-0055): when the hello response says `forecast: true`, the display asks `GET …/devices/:id/forecast?days=N` (the plugin asks SignalK's Weather API for the vessel's position) after a hello or a new layout and hourly, and keeps the last answer in flash. Tide tiles (ADR-0057) the same way with `tide: true` and `GET …/devices/:id/tide` (the plugin asks signalk-tides' Tides API), every 6 h.
5. Derive the subscription set **from the layout**. Additions = incremental subscribe; any removal = `{"context":"*","unsubscribe":[{"path":"*"}]}` followed by a full resubscribe. A per-path unsubscribe makes signalk-server close the socket (verified in Phase 0).

### Units
SignalK values are SI (m/s, rad, K, ratio, Pa). Each tile declares a display unit. The firmware applies a small conversion table (e.g. m/s to kn, rad to deg, K to °C). Keep that table identical in `packages/schema` (TS) and in firmware, with shared fixtures proving they agree.

## 4. Target repository layout

```
ESPHelm/
├─ CLAUDE.md
├─ docs/
│   ├─ layout-schema.md
│   ├─ phase0-findings.md
│   └─ decisions/            # short ADRs, one file per decision
├─ packages/
│   ├─ schema/               # TS types + JSON Schema + example fixtures (the contract)
│   ├─ plugin/               # signalk-esphelm
│   └─ editor/               # React + Vite UI
├─ firmware/
│   ├─ components/esphelm_runtime/
│   ├─ components/esphelm_tiles_color/   # the colour tile set (ADR-0035)
│   ├─ components/esphelm_tiles_mono/    # the black-and-white tile set (ADR-0035)
│   ├─ components/sdl_screenshot/   # existing
│   ├─ preview/              # the editor's preview modules: the runtime compiled to WebAssembly (ADR-0048)
│   └─ esphelm.yaml          # base package using the runtime
(legacy/ was removed from main; the static YAML apps live on in the ESPHelmv1 git tag)
```

This is the *target*. Do not move existing files until Phase 0 findings are reviewed and the person approves a migration step.

## 5. The golden rules

1. **The schema is the contract.** Change `packages/schema` and its fixtures *first*; update plugin, editor and firmware in the same change. Never let the three drift.
2. **Layout JSON is untrusted input on the device.** The firmware must validate every field, enforce size and count limits, and fall back to the **last known good** layout (or a built-in default page) on any error. A malformed layout must never boot-loop or crash the display. Safety-relevant displays on a boat must degrade gracefully.
3. **Offline first.** The display must work with no server reachable, using the cached layout and showing stale-data indicators, not blank or frozen screens.
4. **Vertical slices.** Each phase ends in something demonstrable end to end. Do not build the editor before the firmware can render one tile from live data.
5. **No big-bang rewrites.** Existing static apps keep working until their widget equivalents are verified. They are no longer in `main`; the `ESPHelmv1` git tag keeps them (`legacy/`).
6. **Resolution agnostic.** Layouts are grid-based. The firmware measures its own canvas at boot and must work at least on 480x480 and 720x720 (existing design goal). Never hard-code pixel positions in a layout.
7. **Ask before irreversible or wide changes**: deleting/moving files, changing the schema's major version, adding heavyweight dependencies, changing license headers.

## 6. Conventions

### General
- Small, reviewable commits. Conventional-commit style messages (`feat(plugin): ...`, `fix(firmware): ...`, `docs: ...`).
- Every non-trivial decision gets a short ADR in `docs/decisions/` (context, decision, consequences).
- Update `docs/layout-schema.md` whenever the schema changes.

### TypeScript (plugin, schema, editor)
- `strict` mode on. No `any` without a comment explaining why.
- Schema defined once (zod or TypeBox, whichever Phase 0 recommends), exporting both TS types and JSON Schema.
- Plugin follows the SignalK plugin API (`plugin.id`, `plugin.schema`, `plugin.start/stop`, `registerWithRouter`). Persist data under `app.getDataDirPath()`. Do not write elsewhere.
- Plugin REST must respect SignalK security. Device endpoints need a documented auth story (read token for devices).
- Editor: React + Vite, mobile-friendly (people will edit from a phone on the boat), light and dark/night themes from day one.

### Firmware (C++ / ESPHome)
- Implement as a proper ESPHome external component (`__init__.py` config schema + C++ class), not as giant lambdas in YAML.
- Be conscious of heap and PSRAM. Avoid per-update allocations in hot paths. Document memory cost of each widget.
- Parse JSON with a bounded, streaming-friendly approach where possible. The schema defines **no fixed size/count limits in v1**; instead the device enforces capacity guards derived from its own memory (max body it can buffer, free-heap watermark while building, nesting depth, fixed string buffers), falls back to the last-known-good layout on any refusal, and reports its capacity in `hello`.
- Targets: ESP32-P4 and ESP32-S3 with PSRAM, **and ESP32-C3/C6 without PSRAM** (design floor: internal RAM only, partial LVGL buffer, build only the visible page and its neighbours).
- Runtime text is limited to **ASCII + `°`** (the compiled font glyph set). The schema enforces this charset for labels.
- The runtime owns a YAML-declared host container; it never adds/removes ESPHome LVGL pages. All `lv_*` calls on the ESPHome main loop only; network I/O in a worker task.
- ESPHome generates `lv_conf.h` from YAML usage: the runtime must enable the LVGL features its catalog needs (`-DLV_USE_LABEL=1`, `-DLV_USE_GRID=1`, …).
- Widgets must be pure functions of (config, current value, theme). No widget may depend on another widget.
- Throttle redraws. Value updates from SignalK can be frequent; do not re-layout on value change.
- Keep log output useful but not spammy at default level.

## 7. Widget catalog

Rendered by the firmware: tiles `value` (optionally coloured: a named colour or zones by value, ADR-0016; text sized to the tile from a ladder of compiled fonts, ADR-0017; a tap opens a graph of its recent values, recorded on the display when switched on, ADR-0018/0019), `gauge` and `bar` (either can be centre zero: a symmetric scale filled from zero, sides port/starboard or plus/minus; text shared in `packages/schema/src/centerZero.ts` and `esphelm_center_zero.h`; ADR-0023), `switch` (a toggle, or with `style: button` the whole tile as a button, its label on it in the largest font that fits up to three lines, and a status LED: green on, dark off, amber blinking while a tap waits, red when unconfirmed, a ring when unknown or offline; new switches in the editor are buttons; text and LED in `packages/schema/src/switchButton.ts`, mirrored in `esphelm_switch.h`; colour displays; ADR-0065), `position` (GPS position as text in four formats, defined once in `packages/schema/src/position.ts` and mirrored in `esphelm_position.h`), `wind_rose` (a tile since 5b, ADR-0010; sized by the device in pixel tiers, which come sooner on displays with smaller fonts, as the engine's do, ADR-0051; its values can record history, ADR-0019; optional laylines for both tacks upwind and downwind, the waypoint bearing and the polar's target angle, geometry shared in `packages/schema/src/windRose.ts` and `esphelm_wind_rose.h`, ADR-0029) `autopilot` (5c; safety rules in ADR-0011: confirm to engage, one-tap standby, course changes only while engaged, status only when small or offline), `graph` (a line graph of a value's recent history, always recorded on the display; window, optional fixed range, zone bands; ADR-0021; after a boot or an outage, recorded values are filled from SignalK's History API through the plugin when the server has a provider, angles too (ADR-0052), and the editor's graph previews draw that history; answer shape in `packages/schema/src/historyBackfill.ts`, parsed by `esphelm_history_backfill.h`; ADR-0049) and `heading_tape` (a compass strip that scrolls with the heading, with COG, waypoint bearing and autopilot target markers; geometry shared in `packages/schema/src/headingTape.ts` and `esphelm_heading_tape.h`; ADR-0022) and `engine` (a large RPM arc, the tile's own path, range and zones like a gauge's, with three free slot gauges `left`, `right`, `bottom` inside it, each with range, zones and an icon (SVG path data flattened by `svgPath.ts`, filled on the display by `esphelm_icon_raster.h`), and four corner values like the wind rose's (`CornerValues`, shared by both tiles); geometry and icons defined once in `packages/schema/src/engine.ts`, the shapes generated into `esphelm_engine_shapes.h` and the scale mirrored in `esphelm_engine.h`; ADR-0032) and `battery` (a battery filled to its state of charge, the tile's own DataItem with value zones and history, plus optional voltage, current, power (else V×A), time remaining, solar and a charging mode text path; positive current charges unless `invertCurrent`; the editor fills SignalK's paths from a battery found under `electrical.batteries`; text and rows shared in `packages/schema/src/battery.ts` and `esphelm_battery.h`, values in `battery_values.h` for both tile sets; ADR-0046) and `tank` (a column filled from the bottom to a tank's level, the tile's own DataItem (`currentLevel`) with value zones and history, in the fluid's colour (`fluid`, else from the path `tanks.<fluid>.…`; red left to the alarm zone, warn and alarm also frame the column; a `color` name overrides), the level over it in black or white by the fill (a second pair of labels the fill clips), the label above and the volume below (`volume`, else level × `capacityPath`); the editor fills SignalK's paths and zones by fluid (low for fresh water and fuel, high for waste) from a tank found under `tanks`; colours, text and rows in `packages/schema/src/tank.ts`, mirrored in `esphelm_tank.h`, values in `tank_values.h` for both tile sets; a base tile, the C3 too; ADR-0067) and `weather` (the conditions as an icon from an OpenWeather icon id, a WMO code or a group text, the temperature, today's low and high, the wind with its compass point and gust, up to three details, all from paths a forecast plugin (openmeteo-signalk's `environment.forecast.*`, which the editor fills in, each value fresh for 2 h) or the boat's sensors publish; rows dropped for the icon and temperature below `WEATHER_FIT`; 13 Material Design Icons flattened into `esphelm_weather_shapes.h`; text in `packages/schema/src/weather.ts`, mirrored in `esphelm_weather.h`; colour displays only; ADR-0054) and `forecast` (*Weather forecast* in the editor; the next 1 to 7 days, each a weekday, an icon, high and low and the wind (an arrow, speed and gust) or rain, from SignalK's Weather API (a provider plugin such as signalk-virtual-weather-sensors) for the vessel's position, asked by the plugin and sent to the display compact, an icon picked from each day's description; no paths; the display keeps the last answer in flash; layout `forecastFit`, text in `packages/schema/src/forecast.ts`, mirrored in `esphelm_forecast.h`, the answer parsed by `forecast_parse.h`; colour displays only; ADR-0055) and `tide` (the tide's curve from 6 h back to 18 h ahead with now marked, the height now with a rising/falling triangle and the next high and low, the station in the caption (drawn stale with "No station near" when signalk-tides finds none, kept so over a restart), from the signalk-tides plugin's Tides API, asked by the plugin for the vessel's station and sent to the display as levels every 15 min from 12 h back to 48 h ahead; no paths; the display keeps the last answer in flash; the plugin's and the display's now from `navigation.datetime`; layout `tideFit`, maths and text in `packages/schema/src/tide.ts`, mirrored in `esphelm_tide.h`, the answer parsed by `tide_parse.h`; colour and mono; ADR-0057; with optional `depth` and `speed` paths the keel and the seabed on the curve when the least water ahead is under `shallow` and the boat is still, "Least 0.4 m" or "Aground 14:20", `tideKeel` in the same files, ADR-0058) and `performance` (the boat speed as a % of the polar, zones on the %, default alarm < 85 and warn < 95, the server's not applied; speed, VMG and TWA against their targets and a "Head up" / "Bear away" hint, from a polar plugin's `performance.*` paths; without one the speed, TWA and a VMG from them) and `tack` (the heading after the tack or gybe from the wind rose's laylines, and with an active waypoint the legs to the mark split along both tacks: "Layline 0.8 nm, 6 min", "Laying the mark", "Tack now"); maths, text and rows in `packages/schema/src/sailing.ts`, mirrored in `esphelm_sailing.h`, values in `sailing_values.h` for both tile sets; colour and mono; ADR-0062) and `race_timer` (the signalk-racer plugin's start countdown and start line from its `navigation.racing.*` paths: Start / Sync, −1 / +1 and Reset and the line's boat and pin ends sent to it as PUTs with object values (ESPHomeSignalK's `put_request_json`), the distance and time to the line, the burn, the favoured end and OCS shown as it sends them; no paths in the tile, the length is signalk-racer's; the countdown run down on the display by the runtime's `RaceTimer` from the last `timeToStart` (after the gun from `startTime` and the clock), shared by every race timer, kept across page changes and offline, beeping on a speaker (`race_short`, `race_long`, `race_gun` tunes); on displays without touch BOOT starts and syncs; text in `packages/schema/src/race.ts`, mirrored in `esphelm_race.h`, values in `race_values.h`; colour and mono; the plugin's `package.json` lists signalk-racer and the other companion plugins under `signalk.recommends` for the App Store; ADR-0063) and `hvac` (heating or climate control: a boolean power path, a temperature, − / + for a target and/or a level, each with min, max and step in the display unit and sent as one PUT in SI a second after the last tap, pending until the path confirms it, 2 to 4 modes picking the row, a status text; controls only from `HVAC_FIT` and online; colour displays only; arithmetic and text in `packages/schema/src/hvac.ts`, mirrored in `esphelm_hvac.h`; ADR-0053) and `clock` (the display's own time and/or date in the layout's time zone, a POSIX rule built by the editor, or UTC; set from `navigation.datetime` or an optional ESPHome time source and kept running offline; text shared in `packages/schema/src/clock.ts` and `esphelm_clock.h`; ADR-0024). After the screen timeout the display can show a faint clock instead of going dark (`settings.screenSaver`, ADR-0024). The colour tile set's specialist tiles (`weather`, `forecast`, `tide`, `performance`, `tack`, `hvac`, `race_timer`) are an optional group, left out of the C3 build with `esphelm_tiles_color: extra_tiles: false` and from its hello; new specialist tiles join it (ADR-0064). Starter layouts porting the legacy apps, a *Tanks* page, plus denser `-720` layouts for large displays, are in `packages/schema/templates/`.
A layout's `settings.rotation` (set in the editor's *Display settings → Mounted*) turns the display for how it is mounted, and the pages are designed for the turned screen; ESPHome's LVGL rotation, on boards with `lvgl: rotation:` (P4, Guition, SDL; not the C3, CYD or WT32-SC01), reported as `capabilities.rotation` in `hello` (ADR-0028).
Black-and-white panels (reflective LCDs) build the mono tile set `esphelm_tiles_mono` instead of the colour one (ADR-0035): `value`, `bar`, `clock`, `position`, `battery`, `tank`, `tide`, `performance` and `tack` as outlined frames and a `wind_rose` without a frame (ADR-0039: no laylines, target or waypoint, no history popup) and an `engine` without a frame (ADR-0040: no history popup, the small gauges from 180 px), and `gauge`, `heading_tape` and `graph` (ADR-0042: zones as dashed and solid bands, the graph's as a ruler beside the line; drawing helpers shared in `mono_draw.h`), warn as a heavy frame, alarm as an inverted tile, every flushed pixel thresholded to black or white (`esphelm_mono.h`); `hello.display.kind: mono`, and the editor previews in black and white with *Plain* / *Inverted* themes. First board: the Waveshare ESP32-S3-RLCD-4.2 (kylehase's ST7305 driver, `ink_on: true`, KEY/BOOT buttons through `tap()`).
Layouts have three themes: `day`, `dark` (the editor's dark look, full colours) and `night` (red on black); automatic day/night swaps between night and the day-side theme, day or dark as last picked on the display (ADR-0034). Firmware reports `capabilities.darkTheme`; older firmware refuses a dark layout.
Every display also shows SignalK alarms (`notifications.*`) in a banner above the page (ADR-0014); an `alarms` tile lists them all at once from the banner's table, worst first, with ages and an ACK per row, optionally one branch (`prefix`); age text shared in `packages/schema/src/alarms.ts` and `esphelm_alarm_age.h` (ADR-0038, colour displays). A display with a speaker (the P4: ES8311, `sound:` naming ESPHome's `rtttl`) plays alarm tones for notifications whose `method` asks for sound, until acknowledged, and a click when a touch lands on something that reacts; volume, clicks and a mute of all sound (emergencies too, a footer icon, ADR-0047) in `settings.sound` and the display's *Settings* tab; when tones play defined once in `packages/schema/src/sound.ts`, mirrored in `esphelm_sound.h` (ADR-0033).
Firmware updates from the editor (ADR-0036): images uploaded or fetched from the latest GitHub release when pressed (`manifest.json`), matched to displays by the marker `ESPHELM-IMAGE/1 fw=… board=… kind=…` compiled into every image, served once per request; rollback from `safe_mode`. The first install stays over USB.
The plugin lists five demo displays in the editor (480x480, 720x720, 480x320, 400x300 mono, 320x240 without PSRAM; `packages/plugin/src/demo.ts`, ADR-0041), so people without a display can try it: hellos as their firmware sends them, layouts saved but never served, no deltas, hello with a demo id refused; plugin setting `demoDisplays`, on by default. More of any size (160 to 1280 px) and kind can be added and deleted in the editor, with one of the firmware's font sets so the previews draw them (`checkCustomDemo` in `packages/schema/src/demo.ts`, kept in `demos.json`).
The editor shows when a display's SignalK token expires and its *Remove display* deletes the display's SignalK device too, through signalk-server's admin REST from the browser (ADR-0044).
Every layout has a footer with a settings menu button (ADR-0025); with several pages its title opens a list of the pages, a tap on one shows it (`page_list.cpp`, ADR-0056). It opens a panel with a *Settings* tab (brightness, Day / Night / Auto and *Screen off*; saved on the display until the layout changes them), a *Network* tab (Wi-Fi and the SignalK server: *Change server*, *Forget server*, and *Factory reset* at the bottom; ADR-0026) and an *Info* tab (the display, SignalK with delta counters from ESPHomeSignalK, layout and clock).
The firmware has no configuration compiled in (ADR-0026): Wi-Fi comes from ESPHome's captive portal on the display's own setup network (a password per display, shown with a QR code; open only after a power-up without Wi-Fi), and the SignalK server is found with mDNS. ESPHomeSignalK binds the token to the server it came from and never moves to another on its own.
Zones in the server's metadata replace the zones of `value`, `gauge`, `bar` and `graph` tiles; the display reads and follows them (ADR-0020).
Page kinds: only `grid`. `chart` is a tile (ADR-0030; a page kind in 5d, ADR-0012): SignalK chart tiles converted to RGB565 by the plugin, vessel and anchor watch, the active route and next waypoint from SignalK's course API (route points served compact by the plugin, an edge arrow when the waypoint is off the chart; geometry shared in `packages/schema/src/chartRoute.ts` and `esphelm_chart_route.h`; ADR-0037), north up, heading up or course up (`orientation`, a compass button on the display cycles it, the map drawn into one buffer and turned; ADR-0060), panned by a drag and zoomed by a pinch (the runtime listens to the touchscreen for the second finger, `Fingers`, `esphelm_chart_view.h`; map tiles not there yet drawn as an empty grid; back to the vessel by a button, after 2 min without a touch or on an anchor alarm; ADR-0059), PSRAM displays only; every chart tile on a display shares one store of map tiles (`chart_store.cpp`), so charts of the same chart and zoom cost no extra memory. Stored chart pages are migrated by `migrateLayout`.
The editor draws each page with the firmware's own parser, renderer and tile set compiled to WebAssembly (`firmware/preview/`, one module per font set: `color-480`, `color-720`, `color-cyd`, `mono-400`, picked by the display's reported fonts), its editing grid laid over the canvas; the HTML previews remain where no module matches, the layout is refused, and for chart and graph tiles (ADR-0048).
Later: possibly a plugin bridge to SignalK's v2 Autopilot API; chart tiles cached on flash.
Weather comes from SignalK paths through the `weather` tile (ADR-0054), the next days from SignalK's Weather API through the plugin and the `forecast` tile (ADR-0055). The clock has its own sources (ADR-0024).

## 8. Verification (you must be able to check your own work)

Toolchain: ESPHome 2026.12.3, LVGL 9.6.0, ESP-IDF 6.1.1, Node 22 (Phase 0 verified 2026.9.1 with LVGL 9.5.0 and ESP-IDF 5.5.5). The ESPHome CLI is `~/venv/bin/esphome` (not on PATH).

- The static apps are no longer in `main`: check out the `ESPHelmv1` tag to validate or build them.
- Run the host build: `.esphome/build/<name>/.pioenvs/<name>/program` (F11 saves `screenshot_YYYYMMDD_HHMMSS.bmp` in the CWD; needs an X display)
- Dev SignalK: `PORT=3999 signalk-server -c <scratch-dir> --sample-nmea0183-data [--securityenabled]`. **Never run it without `-c`**: that uses the real `~/.signalk`.
- TS packages (npm workspaces, from the repo root): `npm ci`, `npm run generate` (units TS/C++ + JSON Schemas; output is committed), `npm test` (includes a g++-built C++ units test), `npm run typecheck`, `npm run lint`, `npm run build`.
- Runtime firmware: `~/venv/bin/esphome compile firmware/esphelm_sdl.yaml` (desktop), `firmware/esphelm_p4.yaml` (P4-86), `firmware/esphelm_waveshare_p4_lcd43.yaml` (Waveshare ESP32-P4-WIFI6-Touch-LCD-4.3 Standard, 480×800 portrait, chip rev 3.2), `firmware/esphelm_waveshare_p4_lcd43_rev1.yaml` (chip rev 1.3), `firmware/esphelm_waveshare_p4_lcd7.yaml` (Waveshare ESP32-P4-WIFI6-Touch-LCD-7, 720×1280 portrait), `firmware/esphelm_guition_4848s040.yaml` (Guition S3 480×480), `firmware/esphelm_waveshare_s3_lcd4.yaml` (Waveshare ESP32-S3-Touch-LCD-4, 480×480), `firmware/esphelm_waveshare_s3_lcd4v4.yaml` (its revision V4: a CH32V003 in place of the TCA9554), `firmware/esphelm_cyd.yaml` (ESP32-2432S028R, 320×240, no PSRAM; desktop preview `firmware/esphelm_sdl_cyd.yaml`), `firmware/esphelm_wt32sc01.yaml` (Wireless-Tag WT32-SC01, 480×320, ESP32 with PSRAM, the CYD's fonts), `firmware/esphelm_c3_compile_check.yaml` (compile-only), `firmware/esphelm_sdl_mono.yaml` (desktop, 400×300 black and white), `firmware/esphelm_rlcd.yaml` (Waveshare ESP32-S3-RLCD-4.2, 400×300 reflective, buttons, no touch). The device builds need no secrets (ADR-0026: Wi-Fi from the captive portal, the server from mDNS); the SDL builds get their host and port with `-s`. Reference: `docs/firmware-runtime.md`.
- Firmware end to end: `npm run build && npm run e2e:sdl` (SDL build against a real signalk-server on port 3993, 193 golden screenshots in `firmware/test/golden/`, including the autopilot flow, tank tiles (ADR-0067), weather tiles (ADR-0054), forecast tiles against a stand-in weather provider (ADR-0055), tide tiles against a stand-in for signalk-tides, with the keel on the curve (ADR-0057, ADR-0058), performance and tack tiles (ADR-0062), the race timer against a stand-in for signalk-racer with its clock frozen (ADR-0063), the alarms panel (ADR-0038), the active route on a chart, panning and pinching it (ADR-0037, ADR-0059), a firmware update of the SDL program itself and a damaged one (ADR-0036), engine tiles and chart tiles (sharing their map tiles) against stand-in plugins, laylines on the wind rose, alarms, display settings, the boot guard, offline 720×720 renders via `firmware/esphelm_sdl_720.yaml`, a 1280×800 screen turned to portrait via `firmware/esphelm_sdl_wide.yaml`, and the 400×300 black-and-white build `firmware/esphelm_sdl_mono.yaml` against its own server (with its wind rose, engine, gauge, heading tape and graph tiles), and HTTPS/WSS with the certificate pinned and a changed one refused via `firmware/esphelm_sdl_tls.yaml` against a server with SSL (ADR-0043); `UPDATE_GOLDEN=1` re-records, review them by eye). Needs an X display.
- ESPHomeSignalK unit tests: `../ESPHomeSignalK/tools/test_cpp.sh`.
- Editor: `npm run dev -w @esphelm/editor` (Vite, proxies to `ESPHELM_SIGNALK`, default http://localhost:3000); served by SignalK at `/signalk-esphelm/` after `npm run build`. Browser e2e: `npm run build && npm run e2e:editor` (installed Google Chrome via playwright-core; `CHROME=` to override). Reference: `docs/editor.md`.
- Editor preview modules (ADR-0048): `npm run generate:preview` rebuilds `packages/editor/src/preview/modules/` (committed) from the SDL builds' fonts and LVGL with Emscripten 4.0.10 (`source ~/emsdk/emsdk_env.sh`); CI rebuilds them and fails when they differ. Run it after any change to the runtime's parser, renderer or a tile set. `firmware/test/preview.wasm.test.ts` (in `npm test`) renders SDL goldens through them.
- Plugin end to end: `npm run build && npm run e2e -w signalk-esphelm` (real signalk-server with security on, throwaway config dir, real tokens). `SIGNALK_SERVER=/path/to/bin/signalk-server` selects an install; several exist on this machine (2.17.2 in ~/.npm-global, 2.19.0 in /usr/local, 2.26.0 in ~/node_modules, 2.30.0 under nvm Node 22, 2.36.0 under nvm Node 26, which the real server runs). CI uses 2.36.0.

- **CI:** `.github/workflows/ci.yml` runs unit tests, types, lint and the plugin and editor e2e (`checks`), and the SDL firmware e2e under `xvfb-run` (`firmware-sdl`); `.github/workflows/plugin-ci.yml` runs SignalK's reusable plugin CI on `packages/plugin`, which the SignalK plugin registry needs on the published commit for the App Store score; it skips commits whose `@esphelm/schema` npm lacks yet (a release PR), and `npm.yml` starts it on the published commit after publishing. `.github/workflows/release.yml` builds the P4-86, P4 4.3-inch (both chip revisions), P4 7-inch, Guition, Waveshare S3-Touch-LCD-4 (both revisions), CYD, WT32-SC01 and RLCD firmware on a `v*` tag matching `ESPHELM_FIRMWARE_VERSION` (which `signalk-esphelm` and the editor share, ADR-0050; `firmware/test/versions.test.ts`) into a draft release with a `manifest.json` for the plugin's *Check GitHub* (ADR-0031, ADR-0036), its notes starting with the release's section of `CHANGELOG.md`, which the SignalK App Store shows as the changelog (ADR-0045). `.github/workflows/firmware-boards.yml` compiles every board (those plus the C3 compile check) after each merge to main that touches `firmware/`, with each build's flash and RAM in the run's summary; not on PRs. `.github/workflows/npm.yml` publishes `@esphelm/schema` and `signalk-esphelm` when the `release` branch moves (`git push origin main:release`; only commits on main, only versions npm lacks, npm trusted publishing; `docs/plugin-api.md`). The SDL host build needs `libixwebsocket` in `/usr/local`, built from source.

- **Schema/plugin/editor:** unit tests (vitest or jest), type-check, lint, plus contract tests that load every fixture in `packages/schema/fixtures`.
- **Plugin:** run against a local dev SignalK server with a sample-data/demo source so paths have live values. Test the REST endpoints with real HTTP calls (ETag/304 behavior included).
- **Firmware:** `esphome config` for validation; `esphome compile` for build; **SDL host build** (`firmware/esphelm_sdl*.yaml`, `firmware/components/sdl_screenshot`) to render layouts on the desktop and capture screenshots. Use screenshots to verify visual output and for golden-image regression tests.
- **Hardware:** the person will flash and test on the real display. When a change needs a hardware check, say exactly what to look for.

Never claim something works unless you ran it. If you could not run a check (no toolchain, no network, no hardware), say so explicitly.

### Definition of done for any task
- Builds and type-checks cleanly.
- Tests added or updated and passing.
- Fixtures and `docs/layout-schema.md` updated if the schema changed.
- `README.md` updated for a new feature: the feature list, any counts or status it changes, and a screenshot in the gallery (a reviewed SDL golden copied to `docs/images/`).
- Failure modes considered (bad JSON, server down, path missing, value stale).
- Short summary: what changed, how it was verified, what is *not* verified.

## 9. Hard "don'ts"

- Don't copy code, assets or text from Tessera (AGPL-3.0). Take **UX inspiration only**. Don't copy anything from other projects without checking license compatibility and asking first.
- Don't introduce a cloud dependency. Everything runs on the boat's LAN.
- Don't add telemetry or phone-home behavior.
- Don't commit secrets, tokens, Wi-Fi credentials, or personal SignalK URLs. Use `secrets.yaml` (gitignored) and example files.
- Don't remove the SDL tooling. (The static YAML apps were removed from `main` on purpose; they live on in the `ESPHelmv1` tag.)
- Don't weaken validation on the device to "make it work".

## 10. Working style

- Start each task by restating the goal and listing the files you expect to touch. For non-trivial work, propose a plan and wait for approval (use plan mode).
- Prefer the smallest change that proves the point. Explain trade-offs when there are real alternatives.
- When you discover that an assumption in this file is wrong, **propose an edit to this file** instead of working around it.
- Keep a running `docs/phase0-findings.md` (and later phase notes) so context survives between sessions.

## 11. Open questions (update as resolved)

| # | Question | Status |
|---|----------|--------|
| 1 | Which boards must the runtime support? (ESP32-P4 with PSRAM is comfortable; C3/C6 may limit dynamism) | **Resolved:** P4, S3+PSRAM and C3/C6 (no PSRAM) all in scope. Reference C3/C6 board still to pick |
| 2 | Is HomeAssistant remaining a data source (weather/forecast), or does the plugin become the only backend? | **Resolved:** weather from SignalK paths (a forecast plugin or sensors, ADR-0054); the clock from GPS time via SignalK, NTP or HomeAssistant optional (ADR-0024) |
| 3 | Should the plugin proxy/aggregate non-SignalK data (e.g. weather) so the display only talks to one server? | **Resolved for weather:** the plugin proxies SignalK's Weather API for forecast tiles (ADR-0055), as it does the History API (ADR-0049) |
| 4 | zod vs TypeBox for the schema source of truth | **Resolved:** TypeBox (ADR-0001) |
| 5 | Device auth model (SignalK read token on device, how provisioned) | **Resolved:** SignalK access request, read/write token required, device routes outside `/plugins` (ADR-0003) |
| 6 | Does `EspHomeSignalK` support runtime (un)subscription, or does it need changes? | **Resolved:** no; needs a listener API + unsubscribe-all/resubscribe (ADR-0004) |
| 7 | Editor previews: HTML approximation vs SDL-rendered screenshots | **Resolved:** the firmware's own code compiled to WebAssembly draws the page in the editor; the HTML previews stay as the fallback (ADR-0048) |
| 8 | License of ESPHelm and its compatibility with plugin/firmware/editor dependencies | **Resolved:** MIT, no conflicts; firmware binaries are GPLv3 via ESPHome C++. ESPTiles lacks a LICENSE file |
| 9 | Should the SDL host build also ship as a full-screen display on Linux SBCs (e.g. Raspberry Pi), besides the ESP32 displays? | open, an idea. Measured on the dev laptop at 720×720: about 94 MB resident (about 29 MB its own, the rest the desktop's GL driver) against about 400 MB PSS for a minimal Chrome kiosk page. Would need an aarch64 build (ixwebsocket, SDL2 with KMSDRM), a sysfs backlight for brightness, systemd restarts in place of the boot guard, and a check of mDNS discovery on the host |

## 12. Phases (status tracker)

- [x] **Phase 0:** Recon and decisions (no feature code), see `docs/phase0-findings.md`
- [x] **Phase 1:** Contract: schema v1, fixtures, contract tests (`value`, `gauge`, `bar`, `switch`), see `docs/phase1-notes.md`
- [x] **Phase 2:** Plugin skeleton: layout CRUD, device registry, hello/layout endpoints with ETag, version delta, see `docs/phase2-notes.md`
- [x] **Phase 3:** Firmware vertical slice: fetch, cache, render one page of `value` tiles, dynamic subscriptions. Checked on the P4 (`docs/phase3-notes.md`)
- [x] **Phase 4:** Editor MVP: device list, one page, drag tiles, path picker, Save & send. Done, reviewed (`docs/phase4-notes.md`)
- [x] **Phase 5a:** gauge/bar/switch tiles, wind-rose page, multi-page with a footer (no swipe, ADR-0009), editor support, starter layouts (wind, speeds, energy, engine, switchboard). Done, checked on the P4 (`docs/phase5a-notes.md`)
- [x] **Phase 5b:** wind rose becomes a tile (page kind removed, pixel size tiers, 720 templates and SDL 720 check). Done, checked on the P4 (`docs/phase5b-notes.md`)
- [x] **Phase 5c:** autopilot tile (confirm to engage, ADR-0011). Done, checked on the P4 (`docs/phase5c-notes.md`)
- [x] **Phase 5d:** chart page with anchor watch (ADR-0012). Done, checked on the P4 (`docs/phase5d-notes.md`)
- [ ] **Phase 6:** Hardening. This round: boot guard (ADR-0013), alarm banner with acknowledge through the plugin (ADR-0014), display settings in the layout (brightness, start page, auto day/night, screen timeout; ADR-0015). Done, checked on the P4 (`docs/phase6-notes.md`). Mounting rotation (ADR-0028: `settings.rotation`, set in the editor, the layout designed for the turned screen, no per-shape variants) done, checked on the P4. Firmware updates from the editor (ADR-0036) done, checked on the P4. Display access in the editor (ADR-0044: token expiry warning, *Remove display* revokes the SignalK device) done, e2e only

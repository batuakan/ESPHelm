# ESPHelm layout schema, v1

The layout is the contract between the SignalK plugin, the editor and the display firmware. The source of truth is `packages/schema` (TypeBox). This document explains it; when the two disagree, the code and its fixtures win, and this document must be fixed.

| Artifact | Path |
|---|---|
| TypeBox source | `packages/schema/src/{primitives,tiles,pages,layout,hello}.ts` |
| Published JSON Schema | `packages/schema/schema/layout.schema.json`, `hello.schema.json` (generated) |
| Validator | `validateLayout()`, `validateHello()` in `packages/schema/src/validate.ts` |
| Unit table | `packages/schema/units.json`, with generated TS (`src/generated/units.ts`) and C++ (`generated/esphelm_units.h`) twins |
| Fixtures | `packages/schema/fixtures/` (valid, invalid with expected errors, hello, unit cases) |

Regenerate after any change with `npm run generate`. `npm test` fails while generated files are stale.

## 1. Versioning and compatibility
- `version` is the **major** version (`1`). A device rejects any layout whose major it doesn't support (`hello.schema.major`), keeps its last-known-good layout, and logs `UNSUPPORTED_VERSION`.
- Within a major, changes are **additive only**: new optional fields, new tile types, new page kinds.
  - Two exceptions, approved before any release, both pages that became tiles: Phase 5b removed the `kind: "widget"` wind-rose page in favour of the `wind_rose` tile (ADR-0010), and ADR-0030 removed the `kind: "chart"` page in favour of the `chart` tile. The plugin migrates stored layouts on load and the editor imported ones (`migrateLayout`: a 1x1 grid page with the tile); the validator rejects the old shapes with `UNKNOWN_PAGE_KIND`. A display with new firmware refuses an old cached chart layout for the same reason, and shows its built-in page until the plugin serves the migrated one.
  - The plugin and editor validate strictly (`additionalProperties: false`).
  - **Firmware ignores unknown fields** but validates every field it knows. That lets older firmware accept a layout written for newer firmware of the same major. Verified by `firmware/test/parser.cpp.test.ts`: the C++ parser reports exactly the TS codes and pointers on every fixture and extra mutations, except `UNKNOWN_FIELD`.
  - Slot names are part of a tile type's contract, so an unknown slot is still `UNKNOWN_SLOT` on the device.
  - The plugin doesn't send a device a tile type it didn't list in `hello.widgets`.
- Removing or changing the meaning of a field requires a new major (CLAUDE.md golden rule 7: ask first).

## 2. Structure

```
Layout
├─ version: 1
├─ id: Id
├─ name?: Label
├─ theme: "day" | "dark" | "night"
├─ pages: Page[]            (at least 1)
└─ settings?: Settings      display settings (Phase 6, see below)

Page = GridPage                       (discriminator: kind; the only kind)

GridPage                              kind: "grid"
├─ id: Id, title?: Label
├─ grid: { cols ≥ 1, rows ≥ 1 }
└─ tiles: Tile[]            (at least 1)

Tile = value | gauge | bar | switch | position | wind_rose | autopilot | graph | heading_tape
     | clock | chart                         (discriminator: type)
  common: id, x ≥ 0, y ≥ 0, w ≥ 1, h ≥ 1   (grid cells, 0-based)

A full-screen wind rose or chart is a 1x1 grid page with one such tile.
```

### Primitives

| Name | Rule | Error code |
|---|---|---|
| `Id` | `^[a-z0-9][a-z0-9_-]*$` | `INVALID_ID` |
| `Label` | printable ASCII + `°` (`^[\x20-\x7E°]*$`, exported as `LABEL_PATTERN`). The firmware fonts contain only these glyphs. | `INVALID_LABEL` |
| `SkPath` | dot-separated segments of `[A-Za-z0-9_-]`, relative to `vessels.self`; **no wildcards** in v1 | `INVALID_PATH` |
| `UnitId` | an id from `units.json` (§4) | `UNKNOWN_UNIT` |
| `Decimals` | integer 0..6 | `OUT_OF_RANGE` |

There are **no size or count limits** in the v1 schema (no max pages, tiles, string length). Each device protects itself with memory-derived capacity guards and reports its capacity in `hello.capacity` (§5). The editor uses that to warn before sending a layout that won't fit.

### DataItem
A value bound to one SignalK path. It is used by `value`/`gauge`/`bar` tiles and by wind rose slots.

| Field | Type | Notes |
|---|---|---|
| `path` | SkPath | required |
| `unit` | UnitId | display unit; omitted = show the SI value as received |
| `decimals` | 0..6 | fixed decimals |
| `label` | Label | caption, e.g. `"SOG"` |
| `staleAfter` | number > 0 | seconds without an update before the value is shown as stale |

### Grid tiles

| `type` | Extra fields | Notes |
|---|---|---|
| `value` | DataItem + `color?`, `zones?` (value zones), `history?` | big number + label + unit; the number coloured by a fixed colour or by value (below); a tap opens its history graph |
| `gauge` | DataItem + `min`, `max`, `zones?`, `centerZero?`, `sides?` | round gauge with needle; centre zero below |
| `bar` | DataItem + `min`, `max`, `zones?`, `orientation?` (`horizontal` / `vertical`), `centerZero?`, `sides?` | tank level, SoC; centre zero below |
| `switch` | `path`, `label?`, `style?` | boolean path: shows state, sends a PUT to the same path when tapped. Takes no `unit`. `style`: `toggle` (default) or `button`, see below |
| `wind_rose` | `config?`, `slots`, `history?` | see below |
| `autopilot` | `label?`, `modes?`, `config?` | see below |
| `graph` | DataItem + `window?`, `min?`, `max?`, `zones?` (value zones) | line graph of the value's recent history, see below |
| `heading_tape` | `label?`, `span?`, `markers?`, `config?`, `staleAfter?` | compass strip that scrolls with the heading, see below |
| `clock` | `label?`, `show?`, `hour12?`, `seconds?`, `dateFormat?`, `utc?` | the display's time and/or date, see below |
| `engine` | DataItem + `min`, `max`, `zones?`, `slots` | a large RPM arc with three small gauges inside it, see below |
| `battery` | DataItem + `zones?` (value zones), `history?`, `voltage?`, `current?`, `power?`, `timeRemaining?`, `solar?`, `chargingModePath?`, `invertCurrent?` | a battery filled to its state of charge, with what it is doing, see below |
| `tank` | DataItem + `fluid?`, `color?`, `zones?` (value zones), `history?`, `volume?`, `capacityPath?` | a column filled to a tank's level in the fluid's colour, with its volume, see below |
| `weather` | `label?`, `conditionPath?`, `descriptionPath?`, `temperature?`, `low?`, `high?`, `wind?`, `windDirectionPath?`, `gust?`, `details?` | conditions as an icon, the temperature, today's low and high, the wind and up to three more values, see below |
| `forecast` | `label?`, `days?`, `temperatureUnit?`, `windUnit?`, `show?` | the next days from SignalK's Weather API through the plugin, a weekday, icon, high and low and the wind (arrow, speed and gust) or rain each; no paths, see below |
| `tide` | `label?`, `unit?`, `hour12?` | the tide from signalk-tides through the plugin: a curve 6 h back to 18 h ahead with now marked, the height now and whether it rises, the next high and low; no paths, see below |
| `performance` | `label?`, `speedUnit?`, `zones?` (of the %), `config?` | the boat speed as a % of the polar, with the speed, VMG and true wind angle against their targets and a steering hint, see below |
| `tack` | `speedUnit?`, `distanceUnit?`, `config?` | the heading after a tack or gybe, and with a waypoint the distance to the layline and "Tack now", see below |
| `hvac` | `label?`, `powerPath`, `temperature?`, `target?`, `level?`, `mode?`, `statusPath?` | heating or climate control: power, temperature and − / + by PUT, see below |
| `race_timer` | `distanceUnit?`, `sound?` | the signalk-racer plugin's start countdown and start line: sync, the distance and time to the line, the time to burn and the favoured end, see below |

`min`, `max` and zones are in **display units**. A `Zone` is `{ from, to, state }` with `state` one of `normal`, `warn`, `alarm`, `emergency` (the SignalK alarm states). The theme supplies the colours; layouts never carry hex colours.

**Zones on the server (ADR-0020):** when the SignalK server has usable zones in a path's metadata (`meta.zones`), they replace the `zones` of every `value`, `gauge`, `bar` and `graph` tile on that path, of an `engine` tile's RPM (not its slots) of a `battery` tile's state of charge and of a `tank` tile's level, on the display and in the editor's preview. A tile's own `zones` apply when the server has none. The layout itself doesn't change.

### Centre-zero gauges and bars (ADR-0023)
For values either side of zero: rudder angle, heel, rate of turn, battery current, trim.
- `centerZero` (optional boolean): the scale is centred on zero and fills from zero to the value. It needs `min < 0 < max` (`INVALID_RANGE` on `/min`).
- **Symmetric scale:** it is drawn from −M to M, with M the larger of |min| and |max| (`centerZeroSpan()`). `min` and `max` still clamp the value and bound the zones.
- `sides` (optional): `portStarboard` (default) or `plusMinus`. Without `centerZero` it has no effect.
  - **portStarboard:** the magnitude and P or S ("12 ° P"), filled red to port and green to starboard.
  - **plusMinus:** signed ("+8.2 A"), one colour. A vertical bar has positive up.
- **Text:** `centerZeroText()` and `centerZeroTick()` in `centerZero.ts`, mirrored by the firmware's `esphelm_center_zero.h`, with shared cases in `fixtures/center-zero.cases.json`. A value that rounds to zero has no side or sign.
- **Angles:** use `deg180` (−180…180), not `deg`, which wraps to 0–360.
- Older firmware ignores both fields and draws a plain gauge or bar.

```json
{ "type": "gauge", "id": "rudder", "x": 0, "y": 0, "w": 1, "h": 1,
  "path": "steering.rudderAngle", "unit": "deg180", "decimals": 0, "label": "Rudder",
  "min": -35, "max": 35, "centerZero": true }
```

### Switch buttons (ADR-0065)
A switch tile with `"style": "button"` is one big button: the whole tile reacts to a tap, its text is on it and a status LED sits in the top right corner. Without `style` (or with `toggle`) it is a caption over a toggle, as before.

- **Text:** the `label`, else a name made from the path (`switchButtonText()` in `src/switchButton.ts`, mirrored by `esphelm_switch.h`): the last part that isn't `state` or `value`, split into words ("electrical.switches.anchorLight.state" is "Anchor light", "…AIS.state" is "AIS").
- **Size is the device's business** (`SWITCH_BUTTON_FIT`): the largest of the display's fonts, its line height at most 24 % of the tile's height but never ruling out the smallest (so a panel of buttons reads evenly), in which the text breaks at spaces into at most 3 lines; else the smallest font, a word too wide for the tile cut with "...". The text is always centred; small tiles keep less padding.
- **LED** (`switchLed()`): green when on (and the tile tinted), dark when off, amber and blinking while a tap waits for the path to confirm it, red with "!" when it never did (5 s), a hollow ring when the state is unknown or the display is offline. At night all of these are reds.
- **Offline,** a tap does nothing.

```json
{ "type": "switch", "id": "ais", "x": 0, "y": 0, "w": 1, "h": 1,
  "path": "electrical.switches.ais.state", "label": "AIS TX", "style": "button" }
```

### Value tile colours (ADR-0016)
- `color` (optional): `blue`, `green`, `yellow`, `orange`, `red` or `purple`. By day, each is its own colour; at night all are the night text red (night vision).
- `zones` (optional): `{ from?, to?, state }`, in display units. A value tile has no `min`/`max`, so a missing end is open: `{ "to": 2, "state": "alarm" }` means "2 or less". At least one end is required, and `from` must be below `to` when both are given (`INVALID_ZONE`). Both ends are included, and the last matching zone wins (`valueZoneState`).
- The number is coloured, in this order: muted when stale; a matching zone's colour (at night a `normal` zone uses the text colour; the dark theme keeps its green); the fixed `color`; the theme's text colour. Older firmware ignores both fields and shows the value uncoloured.
- `history` (optional boolean, ADR-0018, ADR-0019): `true` makes the display record the value from boot, and a tap on the tile opens a graph of it (10 min, 1 h and, on displays with PSRAM, 6 h). Absent or `false`: nothing records. Older firmware ignores it. Angles (units with a wrap range) average on the circle.

```json
{ "type": "value", "id": "depth", "x": 0, "y": 0, "w": 1, "h": 1,
  "path": "environment.depth.belowTransducer", "unit": "m", "color": "blue",
  "zones": [{ "to": 3, "state": "warn" }, { "to": 2, "state": "alarm" }] }
```

### Wind rose tiles
A `wind_rose` tile draws a fixed design and exposes **named slots at predetermined positions**. Each slot shows a DataItem you choose. Slots are optional; an empty slot shows nothing. It can sit next to other tiles and several can share a page.

| Slots | `config` (all optional) |
|---|---|
| `center1`, `center2`, `center3` (stacked in the centre of the rose); `topLeft`, `topRight`, `bottomLeft`, `bottomRight` (in the tile's corners, outside the ring) | `apparentAngle` (default `environment.wind.angleApparent`), `trueDirection` (default `environment.wind.directionTrue`), `heading` (default `navigation.headingTrue`), `showTrueWind` (default `true`) |

An unknown slot name gives `UNKNOWN_SLOT`. Defaults are exported as `WIND_ROSE_DEFAULTS`, slot names as `TILE_SLOTS.wind_rose`.

**Performance graphics** (optional `config` keys, ADR-0029). Each is off unless turned on and drawn only while its values are fresh:

| Key | Draws | Reads |
|---|---|---|
| `showLaylines` | the heading on each tack: green for starboard tack (TWA − angle), red for port tack (TWA + angle); the beat angle while \|TWA\| < 90, else the gybe angle | `beatAngle` (default `performance.beatAngle`), `gybeAngle` (default `performance.gybeAngle`); used while fresh and within `WIND_ROSE_TACK` (beat 20–80°, gybe 100–175°, any sign), else `fixedBeat` (integer 20–80, absent 45) / `fixedGybe` (integer 100–175, absent 150) |
| `showWaypoint` | a W triangle on the ring at the bearing | `waypointBearing` (default `navigation.course.calcValues.bearingTrue`) |
| `showTarget` | a bar across the ring at the target true wind angle, on the side the wind comes from | `targetAngle` (default `performance.targetAngle`); no fallback |

A `fixedBeat`/`fixedGybe` outside its range gives `OUT_OF_RANGE`, a fraction `INVALID_TYPE`; a switch that isn't a boolean gives `INVALID_TYPE`. The geometry is `roseLaylines()`/`roseTarget()` in `src/windRose.ts`, mirrored by the firmware's `esphelm_wind_rose.h` (`fixtures/wind-rose.cases.json`).

**History** (optional, ADR-0019): the values the rose records, e.g. `"history": ["center1", "apparentAngle"]`.
- Names (`ROSE_HISTORY_KEYS`): the seven slots, then `apparentAngle`, `trueDirection`, `heading`.
- An unknown or repeated name gives `INVALID_VALUE`; a name whose slot is empty records nothing.
- A tap on the rose opens a graph with one button per recorded value. The angles record in degrees.
- Every recorded value counts against the display's limit (`HISTORY.maxValuesPsram` 48, `maxValuesNoPsram` 6); `historyCount(layout)` counts them.

**Size is the device's business.** The layout has no minimum span, because cell size depends on the grid and the screen. The device measures the cell it got (shorter side, in pixels) and draws one of three tiers, `WIND_ROSE_FIT` (generated into the firmware's `esphelm_sizes.h`):

| Tier | Shorter side | Drawn |
|---|---|---|
| full | ≥ 260 px | compass card, heading, centre slots (the biggest font at which all fit); corner slots where they fit outside the ring |
| compact | ≥ 150 px | ring, sectors, pointers, as many slots as fit |
| pointers | < 150 px | ring, sectors and pointers only |

The pixel numbers are for displays whose smallest font has a line height of 26 px or more (the 480x480 and 720x720 builds). A display with smaller fonts reaches each tier proportionally sooner, `fitPx(px, smallestLine)`: 140 and 81 px with the CYD's and the WT32-SC01's fonts (ADR-0051). The editor shows the expected tier for the selected display, from its reported fonts.

### Chart tiles
A map (ADR-0012; a tile since ADR-0030, a page before): tiles of a SignalK chart centred on the vessel, north up, heading up or course up (ADR-0060), with the vessel, the anchor position, alarm radius and alarm when `anchor` is on, and the active route with the next waypoint when `route` is on (ADR-0037). Only displays with PSRAM render it; they list `chart` in `hello.widgets`, so the plugin refuses chart layouts for others. Several chart tiles can share a page or a layout: the display keeps one store of map tiles for all of them, so charts of the same chart and zoom cost no extra memory.

`ChartTile`: `type: "chart"`, the common placement, `chart` (ChartId: `[A-Za-z0-9][A-Za-z0-9._-]*`, a SignalK chart identifier), `zoom?` (1–20), `anchor?` (boolean), `route?` (boolean), `orientation?` (`north`, `heading` or `course`) and `config?` with the paths below. Defaults are exported as `CHART_DEFAULTS`:

| Field | Default |
|---|---|
| `zoom` | 15 |
| `anchor` | true |
| `orientation` | `north` |
| `config.positionPath` | `navigation.position` |
| `config.headingPath` | `navigation.headingTrue` |
| `config.cogPath` | `navigation.courseOverGroundTrue` (course up) |
| `config.sogPath` | `navigation.speedOverGround` (course up holds its angle below 1 kn) |
| `config.anchorPositionPath` | `navigation.anchor.position` (null when the anchor is up) |
| `config.anchorRadiusPath` | `navigation.anchor.maxRadius` (metres) |
| `config.anchorAlarmPath` | `notifications.navigation.anchor` (alarm when `state` is not `normal`/`nominal`) |
| `route` | true |
| `config.activeRoutePath` | `navigation.course.activeRoute` (`{href: "/resources/routes/<id>", pointIndex, pointTotal, reverse}`, null without a route) |
| `config.nextPointPath` | `navigation.course.nextPoint` (`{position, ...}`, null without a course) |
| `config.previousPointPath` | `navigation.course.previousPoint` (the start of the leg sailed) |
| `config.distancePath` | `navigation.course.calcValues.distance` (metres, shown in nm) |

**The route (ADR-0037):** the course delta only names the route; the display gets its points from the plugin (`GET /signalk/v1/api/esphelm/routes/:id`, at most `MAX_ROUTE_POINTS` = 500, thinned by the plugin). It draws the legs (those sailed faint), a dot per point, and the leg being sailed bold; the next waypoint is a ring, or an arrow at the edge pointing at it when it is off the chart (`edgeArrow()` in `src/chartRoute.ts`, mirrored in `esphelm_chart_route.h`, `fixtures/chart-route.cases.json`). Old firmware ignores `route` and the new paths.

**Orientation (ADR-0060):** `heading` turns the map so the heading points up, `course` so COG does; each while its value is fresh, north up without it. The display has a compass button that cycles the orientation, kept until the next layout. Old firmware ignores `orientation`, `cogPath` and `sogPath` and shows north up.

A bad or missing `chart` is `INVALID_ID` / `MISSING_FIELD` at `/pages/i/tiles/j/chart`; `zoom` outside 1–20 is `OUT_OF_RANGE`; an `orientation` other than the three is `INVALID_VALUE`.

**Size is the device's business** (`CHART_FIT`, generated into `esphelm_sizes.h`): the zoom buttons show from 200 px on the cell's shorter side and the position line and the distance to the next waypoint from 260 px; below 200 px an anchor alarm frames the tile in red instead of the banner (the alarm banner above the page names it).

### Position tiles
GPS position as text: latitude over longitude. The display picks the largest font that fits the tile.

| Field | Notes |
|---|---|
| `path` | default `navigation.position` (an object with `latitude` and `longitude` in degrees) |
| `label` | optional caption |
| `format` | `ddm` (default), `dms`, `dd` or `decimal`, see below |
| `decimals` | 0–6, of the last part (minutes, seconds or degrees); default per format |
| `staleAfter` | seconds, as for other tiles |

| `format` | Example | Default decimals |
|---|---|---|
| `ddm` | `60° 09.000' N` / `024° 57.000' E` | 3 |
| `dms` | `60° 09' 00.0" N` / `024° 57' 00.0" E` | 1 |
| `dd` | `60.15000° N` / `24.95000° E` | 5 |
| `decimal` | `60.150000` / `24.950000` (negative south and west) | 6 |

- In `ddm` and `dms`, latitude degrees have 2 digits and longitude 3, as on charts.
- Rounding carries into the next unit: `59° 59.9999'` at 3 decimals is `60° 00.000'`.
- A value that isn't a position (latitude outside −90…90, longitude outside −180…180, or not numbers) shows `--`.
- `formatPosition()` in `@esphelm/schema` defines the text. The firmware's `esphelm_position.h` mirrors it, and both are checked against `fixtures/position.cases.json`.

There's no `unit` (`UNKNOWN_FIELD`); `POSITION_DEFAULTS` has the defaults.

### Graph tiles
A line graph of a value's recent history (ADR-0021): the caption and live value on top, the window's points below, the newest on the right. The display records the value itself from boot, as for a value tile with `history: true`, and a tap opens the history popup on it.

| Field | Notes |
|---|---|
| DataItem | `path`, `unit`, `decimals`, `label`, `staleAfter`, as for a value tile |
| `window` | `10m` (default), `1h` or `6h` (`GRAPH_WINDOWS`). A display without PSRAM keeps only 10 min and 1 h, so `6h` shows 1 h there (`graphWindowIndex()`) |
| `min`, `max` | optional, both or neither (`INVALID_RANGE`): a fixed y axis in display units, `min` below `max`. Absent: the axis follows the points (their extent plus 10 % each side). A fixed axis clips the line at its edges |
| `zones` | optional value zones, `{ from?, to?, state }` as on a value tile: faint bands behind the line, and they colour the live value. The server's zones replace them (ADR-0020) |

- **It always records:** there's no `history` field (`UNKNOWN_FIELD`). Every graph counts against the display's limit (`HISTORY.maxValuesPsram` 48, `maxValuesNoPsram` 6) in `historySeries()` order. A graph over the limit shows "No history on this display".
- **Axis labels:** from `GRAPH_FIT.axisHeight` (120 px) of content height, the tile also shows its y range and the window's start ("-10 m") and "now". Smaller tiles draw the line only. The editor's size hint says which.
- **Angles** (units with a wrap range) are drawn around their circular mean, so a line across north doesn't jump, unless the axis is fixed: then they stay in the unit's range. Zone bands aren't drawn for angles around their mean.
- Older firmware doesn't list `graph` in its hello `widgets`, so the plugin refuses to assign such a layout to it (`UNSUPPORTED_WIDGET`).
- **History from the server** (ADR-0049): when the server has a history provider, the display fills what it hasn't recorded yet from it after a boot or a new layout, so the graph is full at once, and the gaps it recorded while offline. Angles are averaged on the circle by the plugin (ADR-0052). See §5.

```json
{ "type": "graph", "id": "depth", "x": 0, "y": 0, "w": 2, "h": 1,
  "path": "environment.depth.belowTransducer", "unit": "m", "label": "Depth",
  "window": "1h", "zones": [{ "to": 3, "state": "alarm" }] }
```

### Heading tape tiles
A compass strip that scrolls with the heading under a fixed centre line, with the heading as a number above it (ADR-0022). Whole degrees: there's no `unit` or `decimals` (`UNKNOWN_FIELD`). The number gets "T" or "M" from the heading path, as on the wind rose.

| Field | Notes |
|---|---|
| `label` | optional caption |
| `span` | degrees across the tape, an integer 30–180 (`OUT_OF_RANGE`); default 90 |
| `markers` | which markers to draw: `cog`, `bearing`, `target`, each at most once (`INVALID_VALUE`). Absent: all three; `[]`: none |
| `config` | the paths, all optional: `headingPath` (default `navigation.headingTrue`), `cogPath` (`navigation.courseOverGroundTrue`), `bearingPath` (`navigation.course.calcValues.bearingTrue`, the next waypoint), `targetPath` (`steering.autopilot.target`) |
| `staleAfter` | seconds, as for other tiles |

- **Markers:** COG is a triangle under the tape ("C"), the waypoint bearing a diamond ("W"), the autopilot target a notch above it ("A"). A marker shows only while its value is fresh, so without a route or an autopilot those just don't appear. A marker beyond the tape's edge is drawn as an arrow at that edge, on the side of the shorter turn.
- **Ticks** (`tapeMarks()` in `headingTape.ts`, mirrored by the firmware's `esphelm_heading_tape.h`, shared cases in `fixtures/heading-tape.cases.json`): every 30° major and labelled (N, E, S, W at the cardinal points), every 10° medium, every 5° minor where they're at least `HEADING_TAPE_FIT.minorTickPx` apart; every 10° labelled where 10° is at least `HEADING_TAPE_FIT.label10Px` wide.
- **True and magnetic aren't converted.** Each marker is drawn at its own value, so a magnetic heading with true markers puts them off by the magnetic variation. Keep the paths alike; the editor warns when they differ.
- Defaults are exported as `HEADING_TAPE_DEFAULTS`, marker names as `HEADING_TAPE_MARKERS`.

```json
{ "type": "heading_tape", "id": "hdg", "x": 0, "y": 0, "w": 2, "h": 1,
  "label": "Heading", "span": 60, "markers": ["cog", "target"],
  "config": { "headingPath": "navigation.headingMagnetic" } }
```

### Engine tiles
A large RPM arc, like the legacy engine screen, with three small gauges inside it and up to four values in the tile's corners (ADR-0032). The RPM is the tile's own DataItem, `min`, `max` and `zones`, as on a gauge, so the server's zones apply to it; there's no `centerZero` (`UNKNOWN_FIELD`).

| Field | Notes |
|---|---|
| DataItem | the RPM: `path`, `unit` (usually `rpm`), `decimals`, `label` (shown in the centre, else the unit's label), `staleAfter` |
| `min`, `max`, `zones` | the RPM scale, `min` below `max` (`INVALID_RANGE`), zones inside it (`ZONE_OUT_OF_RANGE`) |
| `slots` | required, may be `{}`: the gauges `left`, `right` and `bottom`, each an `EngineSlot`, and the corner values `topLeft`, `topRight`, `bottomLeft` and `bottomRight`, each a plain DataItem as a wind rose's corners (`UNKNOWN_SLOT` for other names; a range or icon on a corner is `UNKNOWN_FIELD`) |

An `EngineSlot` is a DataItem plus `min`, `max` (required, `MISSING_FIELD`), `zones?` and `icon?`: `oil`, `fuel`, `temperature`, `battery` or `none` (`INVALID_VALUE`). Without an icon the slot shows its `label` in small text. Each slot's range and zones are checked like the RPM's, with pointers such as `/pages/0/tiles/0/slots/left/max`.

- **Icons:** the oil, fuel, temperature and battery icons are SVG path data in `engine.ts` (Material Design Icons, Apache-2.0), flattened to polygons by `svgPath.ts` and filled with the nonzero rule by the firmware and the editor alike.
- **Geometry** (`engine.ts`; the arcs, radii and icon polygons are generated into the firmware's `esphelm_engine_shapes.h`, `engineScale()` and `engineAngle()` mirrored by `esphelm_engine.h`, shared cases in `fixtures/engine.cases.json`): the RPM arc sweeps 240° from lower left over the top to lower right, open at the bottom. `left` and `right` are 90° arcs inside it, both rising upward; `bottom` is an 80° arc in the opening, rising left to right.
- **RPM ticks:** the smallest step of 1, 2 or 5 times a power of ten with at most 8 intervals, labelled; medium ticks halfway, minor ticks every tenth where they're at least `ENGINE_FIT.minorTickPx` apart. A scale reaching 1000 or more is labelled in hundreds, with "x100" under the title. Zones colour a band outside the ticks; ticks in an alarm or emergency zone are red. Slots have 5 ticks.
- **Size tiers** (`ENGINE_FIT`, by the shorter side in display pixels): the slots from `slots` (260), the labels and title from `labels` (160), below that the RPM arc alone. On a display with smaller fonts both come proportionally sooner, `fitPx` (140 and 86 px with the CYD's fonts; ADR-0051).
- **Corner values** show with the slots, each a value over its caption (label and unit) in the label font, else the small one, as on a wind rose, and only where its box clears the RPM arc: outside the circle of radius R, or for a bottom corner, below the arc's ends (`ENGINE_GEOMETRY.corners.openBelow`, 0.52 R under the centre) and outside the bottom gauge (`bottomRadius`, 0.9 R). A wider or taller tile than square has the most room.
- A value that goes stale mutes its needle and icon. Defaults for a new tile are exported as `ENGINE_DEFAULTS`, slot names as `TILE_SLOTS.engine`, icon names as `ENGINE_ICON_NAMES`.

```json
{ "type": "engine", "id": "port", "x": 0, "y": 0, "w": 2, "h": 2,
  "path": "propulsion.port.revolutions", "unit": "rpm", "label": "RPM", "min": 0, "max": 4000,
  "zones": [{ "from": 3200, "to": 4000, "state": "alarm" }],
  "slots": {
    "left": { "path": "propulsion.port.oilPressure", "unit": "bar", "min": 0, "max": 6, "icon": "oil" },
    "bottom": { "path": "propulsion.port.temperature", "unit": "degC", "min": 40, "max": 120,
                "zones": [{ "from": 95, "to": 120, "state": "alarm" }], "icon": "temperature" },
    "topLeft": { "path": "propulsion.port.runTime", "unit": "h", "decimals": 0, "label": "Hours" }
  } }
```

### Clock tiles
The display's own time and/or date, in the layout's time zone (`settings.timeZone`) or in UTC (ADR-0024). A clock has no `path` (`UNKNOWN_FIELD`): the display sets its clock from `settings.clockPath` (GPS time) or from its board's time source, and keeps it running offline. It shows `--`, muted, until it has a time.

| Field | Notes |
|---|---|
| `label` | optional caption |
| `show` | `time` (default), `date` or `both` |
| `hour12` | 12-hour time with AM/PM; default 24-hour |
| `seconds` | show seconds; default off |
| `dateFormat` | `ymd` (2026-11-04, the default), `dmy` (04.11.2026), `mdy` (11/04/2026) or `weekday` (Wed 4 Nov) |
| `utc` | UTC instead of the layout's time zone; the caption says "UTC" |

- **Text** (`clockTime()`, `clockDate()` in `clock.ts`, mirrored by the firmware's `esphelm_clock.h`, shared cases in `fixtures/clock.cases.json`): 24-hour time zero-padded ("09:05"), 12-hour without ("9:05" and "AM"). Defaults are exported as `CLOCK_DEFAULTS`, formats as `CLOCK_DATE_FORMATS`.

```json
{ "type": "clock", "id": "local", "x": 0, "y": 0, "w": 2, "h": 1,
  "show": "both", "hour12": true, "dateFormat": "weekday" }
```

### Alarms tiles
Every active SignalK notification (`notifications.*` in a state above `normal`/`nominal`), worst first, each with its state, message and age and an ACK (ADR-0038). Like a clock it has no `path`: the display reads the alarm banner's table (ADR-0014), so the tile adds no subscriptions, and the banner stays above the page.

| Field | Notes |
|---|---|
| `label` | optional title; default "Alarms" |
| `prefix` | only notifications under this branch, e.g. `notifications.electrical` (`NotificationPrefix`: `notifications` or a branch of it, at most 96 characters, else `INVALID_PATH`); default all |
| `showAcknowledged` | list acknowledged alarms too, dimmed; default true |

- **Order:** unacknowledged before acknowledged, then by state (emergency, alarm, warn, alert), then newest first.
- **Text** (`alarmAge()` and `underPrefix()` in `alarms.ts`, mirrored by the firmware's `esphelm_alarm_age.h`, shared cases in `fixtures/alarms.cases.json`): the age is "now", "12 min", "3 h 05" or "2 d"; a prefix matches whole segments.
- **Size is the device's business** (`ALARMS_FIT`, generated into `esphelm_sizes.h`): rows are at least 48 px tall, as many as fit under the title, with "+N more" when they don't; each row has an ACK from 220 px of content width. Defaults are exported as `ALARMS_DEFAULTS`.

```json
{ "type": "alarms", "id": "engine-room", "x": 0, "y": 0, "w": 2, "h": 2,
  "label": "Engine room", "prefix": "notifications.propulsion", "showAcknowledged": false }
```

### Battery tiles
A battery outline filled to the state of charge, the % beside it, and rows for the rest (ADR-0046). The tile's own DataItem is the **state of charge**, a SignalK ratio: the fill uses it as 0..1 whatever the display unit, and the number is shown in its unit (`pct` gives "78%"). Its `zones` (value zones, open ends allowed, in that unit) colour the fill, and the server's zones replace them as on a value tile. `history: true` records it, and a tap opens its graph (colour displays).

| Field | Notes |
|---|---|
| `voltage` | DataItem, top right beside the label |
| `current` | DataItem, below the battery; its sign says charging or discharging |
| `power` | DataItem beside the current; without it the display shows voltage times current (in W) while both are fresh |
| `timeRemaining` | DataItem, seconds until empty (`capacity.timeRemaining`), shown as "14 h 20 left" while discharging; its unit and decimals are not used |
| `solar` | DataItem on the last row, captioned by its label or "Solar" |
| `chargingModePath` | a text path such as `electrical.chargers.<id>.chargingMode`: "bulk" shows as "Charging: Bulk" |
| `invertCurrent` | `true`: negative current (and power) means charging. Absent: positive is charging, as Victron and most BMS plugins publish. Current and power are always shown with positive meaning charging. |

- **Text** (`timeLeft()`, `batteryState()`, `chargingModeText()`, `batteryStatus()` in `battery.ts`, mirrored by the firmware's `esphelm_battery.h`, shared cases in `fixtures/battery.cases.json`):
  - The time left is "< 1 min", "45 min", "3 h 05" or "2 d 4 h"; nothing when negative or over 99 days.
  - Within 0.1 A either way the battery is idle.
  - The state line: "Charging: Bulk" or "Charging"; "14 h 20 left" or "Discharging"; the charger's mode or "Idle"; without a current, the time left or the mode.
  - A mode is shown without a leading "charging ", capitalised. Nothing for "unknown", "other", over 20 characters or characters the fonts lack.
- **Rows are the device's business** (`batteryRows()` with `BATTERY_FIT`, generated into `esphelm_sizes.h`):
  - Their font is the largest at most 15 % of the content height whose line height fits 8 times in the width.
  - Rows are dropped (solar, the state line, current and power, then the label row) while the battery would be under 40 px tall. A 1x1 tile on a small display shows the battery and its % only.
- **Defaults:** the editor fills a new tile with `batteryDefaults(id)`: SignalK's paths under `electrical.batteries.<id>` for the state of charge in %, voltage, current and time remaining, the id as label, alarm below 20 % and warn to 40 %.

```json
{ "type": "battery", "id": "house", "x": 0, "y": 0, "w": 2, "h": 1,
  "path": "electrical.batteries.house.capacity.stateOfCharge", "unit": "pct", "decimals": 0, "label": "House",
  "zones": [{ "to": 20, "state": "alarm" }, { "from": 20, "to": 40, "state": "warn" }],
  "voltage": { "path": "electrical.batteries.house.voltage", "unit": "V", "decimals": 1 },
  "current": { "path": "electrical.batteries.house.current", "unit": "A", "decimals": 1 },
  "timeRemaining": { "path": "electrical.batteries.house.capacity.timeRemaining" },
  "chargingModePath": "electrical.chargers.main.chargingMode" }
```

### Tank tiles
A column filled from the bottom to a tank's level, thin rules above and below it, the level large over it with its unit under the number, the label above and the volume below (ADR-0067). The tile's own DataItem is the **level**, SignalK's `tanks.<fluid>.<id>.currentLevel`, a ratio: the fill uses it as 0..1 whatever the display unit, and the number is shown in its unit (`pct` gives "65" over "%"). Its `zones` (value zones, open ends allowed, in that unit) colour the fill and frame the column when warn or worse, and the server's zones replace them as on a value tile. `history: true` records it, and a tap opens its graph (colour displays). Colour and mono displays.

| Field | Notes |
|---|---|
| `fluid` | what the tank holds, one of SignalK's tank types: `freshWater`, `wasteWater`, `blackWater`, `fuel`, `lubrication`, `liveWell`, `baitWell`, `gas`, `ballast` (`INVALID_VALUE`). Absent: taken from the path's `tanks.<fluid>.` segment, else unknown (grey) |
| `color` | a value tile colour name for the fill at a normal level, in place of the fluid's (`INVALID_VALUE`) |
| `volume` | DataItem, `currentVolume` (m3), shown under the column in its unit (`L`, `gal`, `m3`; decimals 0 when absent) |
| `capacityPath` | `capacity` (m3): without a fresh `volume`, the volume is the level times this, in the volume's unit or litres. Taken from its first value and never stale (SignalK sends it rarely) |

- **Colours** (`TANK_COLORS` in `tank.ts`, mirrored by `esphelm_tank.h`): fresh water teal, waste water brown, black water dark brown, fuel orange, lubrication olive, live well blue, bait well light blue, gas purple, ballast slate, unknown grey; the same by day and in the dark theme, the text red at night. Red is left to the alarm zone. Warn and alarm fill with the zone's colour and frame the column; stale fills muted.
- **Text on the fill** is black or white by the fill's brightness (`textOnFill()`; black at night), drawn by a second pair of labels the fill clips, so the number changes colour where the level crosses it.
- **Volume** (`tankVolume()`, `volumeText()`): `volume` when fresh and not negative, else level × capacity (level clamped to 0..1, capacity above 0); "102 L", "26 gal", "0.15 m3"; "--" while neither is known, nothing when the tile has neither path.
- **Rows are the device's business** (`tankRows()` with `TANK_FIT`, generated into `esphelm_sizes.h`): their font is the largest at most 14 % of the content height whose line height fits 6 times in the width; the volume, then the label, are dropped while the column would be under 48 px tall; the column is at most 80 % of its height wide, centred. Shared cases in `fixtures/tank.cases.json`.
- **Defaults:** the editor fills a new tile with `tankDefaults(fluid, id)` for the first tank the server has (else fresh water 0): SignalK's level, volume (L) and capacity paths, the fluid's name as label ("Fuel", "Fresh water forward"), and `tankZones(fluid)`: alarm below 10 % and warn to 25 % for fresh water, fuel, lubrication and gas; warn from 75 % and alarm from 90 % for waste and black water; none for the rest. Picking another tank in the drawer moves the paths, and the fluid, label and zones when they were the old tank's defaults.

```json
{ "type": "tank", "id": "fresh", "x": 0, "y": 0, "w": 1, "h": 2,
  "path": "tanks.freshWater.0.currentLevel", "unit": "pct", "decimals": 0, "label": "Fresh water",
  "fluid": "freshWater", "zones": [{ "to": 10, "state": "alarm" }, { "from": 10, "to": 25, "state": "warn" }],
  "volume": { "path": "tanks.freshWater.0.currentVolume", "unit": "L", "decimals": 0 },
  "capacityPath": "tanks.freshWater.0.capacity" }
```

### Weather tiles
The conditions as an icon beside the temperature, and under them text rows (ADR-0054), from SignalK paths: a forecast plugin such as openmeteo-signalk (`environment.forecast.*`), the boat's own sensors (`environment.outside.*`), or both. Colour displays only: the mono tile set doesn't list it in `hello.widgets` and shows its placeholder in its place.

| Field | Notes |
|---|---|
| `label` | optional caption, e.g. "Next hour" |
| `conditionPath` | the conditions, read as an OpenWeather icon id (`01d`..`50n`, `n` picks the night icon), a WMO code (an integer) or a group text (`Clear`, `Clouds`, `Rain`, `Drizzle`, `Thunderstorm`, `Snow`, `Mist`, `Fog`, `Haze`, any case); anything else shows no icon |
| `descriptionPath` | text under the icon, e.g. "overcast": printable ASCII, the first letter capitalised, at most 24 characters |
| `temperature` | DataItem, large beside the icon |
| `low`, `high` | DataItems on one row, "L 3°  H 5°" (°C and °F shortened to °) |
| `wind` | DataItem, the speed: "18 kn SW, gust 24" |
| `windDirectionPath` | radians, where the wind comes from, shown as one of 16 compass points after the speed |
| `gust` | DataItem at the end of the wind row (only with a wind speed) |
| `details` | up to 3 DataItems, a row each with its label on the left (e.g. rain chance in %, pressure in hPa) |

- **Every field is optional:** the tile shows what it is given (a wind-only tile is fine).
- **Stale:** each DataItem has its own `staleAfter`. A forecast comes hourly, so the editor's preset sets 7200 s. The text paths go stale after the tile's longest `staleAfter`: the description and direction are then hidden and the icon drawn muted.
- **Rows are the device's business** (`weatherRows()` with `WEATHER_FIT`, generated into `esphelm_sizes.h`):
  - The rows use the smallest font.
  - They are kept in priority order (wind, description, low and high, the details) while the icon and temperature keep at least 40 px and 40 % of the content height.
  - The icon takes at most 45 % of the width.
- **Text and icons** (`weatherIcon()`, `compassPoint()`, `weatherDescription()`, `weatherLowHigh()`, `weatherWind()` in `weather.ts`, mirrored by `esphelm_weather.h`, shared cases in `fixtures/weather.cases.json`):
  - The 13 icons are Material Design Icons (Apache-2.0), flattened into `esphelm_weather_shapes.h`.
- **Defaults:** the editor fills a new tile with `weatherForecastDefaults()` when the server has `environment.forecast.temperature`, else with `weatherSensorDefaults()`.

```json
{ "type": "weather", "id": "next-hour", "x": 0, "y": 0, "w": 2, "h": 2, "label": "Next hour",
  "conditionPath": "environment.forecast.weather.icon", "descriptionPath": "environment.forecast.description",
  "temperature": { "path": "environment.forecast.temperature", "unit": "degC", "decimals": 0, "staleAfter": 7200 },
  "low": { "path": "environment.forecast.today.temperature.minimum", "unit": "degC", "decimals": 0, "staleAfter": 7200 },
  "high": { "path": "environment.forecast.today.temperature.maximum", "unit": "degC", "decimals": 0, "staleAfter": 7200 },
  "wind": { "path": "environment.forecast.wind.speed", "unit": "kn", "decimals": 0, "staleAfter": 7200 },
  "windDirectionPath": "environment.forecast.wind.direction",
  "details": [{ "path": "environment.forecast.precipitation.probability", "unit": "pct", "decimals": 0, "label": "Rain", "staleAfter": 7200 }] }
```

### Forecast tiles
The next days (ADR-0055) from SignalK's Weather API (a provider plugin such as signalk-virtual-weather-sensors), which the plugin asks for the vessel's position and sends to the display in a compact shape (below). The tile follows no paths. Colour displays only.

| Field | Notes |
|---|---|
| `label` | optional caption; the editor starts with "Weather forecast" |
| `days` | 1 to 7, today first (absent: 5) |
| `temperatureUnit` | `degC` or `degF` (absent: `degC`); the temperatures as "8°/3°", high first |
| `show` | the line under the temperatures: `wind` (an arrow the way the wind blows, then the speed to the gust, "13-19 kn", by `forecastWind()`; the arrow's angle by `forecastArrowDegrees()`), `rain` (the day's precipitation, "2.4 mm") or `none` (absent: `wind`) |
| `windUnit` | `kn`, `mps`, `kmh` or `mph` (absent: `kn`) |

- **Layout is the device's business** (`forecastFit()` with `FORECAST_FIT`, generated into `esphelm_sizes.h`):
  - Days sit in columns at least 56 px wide, or in rows at least 32 px tall when the tile is taller than wide. Days that don't fit are dropped from the end.
  - A column shows the weekday, the icon (at most 60 % of its width), the temperatures and the third line. The third line goes before the icon would get under 20 px.
  - Rows show the third line from 220 px wide.
- **The weekday** is "Today" when the display knows its date, in the layout's `settings.timeZone` as clocks are (ADR-0024). Days before today (an answer kept from yesterday) are skipped.
- **Text** (`forecastWeekday()`, `forecastTemps()`, `forecastRain()` in `forecast.ts`, mirrored by `esphelm_forecast.h`, shared cases in `fixtures/forecast.cases.json`).
- **Without a forecast** (no provider, no position yet, never fetched) the tile says "No forecast". An answer older than 12 hours is drawn muted.

```json
{ "type": "forecast", "id": "week", "x": 0, "y": 0, "w": 3, "h": 1, "label": "Forecast", "days": 5, "show": "rain" }
```

### Tide tiles
The tide (ADR-0057) from the **signalk-tides** plugin's Tides API, which this plugin asks for the vessel's station and sends to the display in a compact shape (below). The tile follows no paths, except its keel's depth and speed when it has them (ADR-0058). Colour and black-and-white displays.

| Field | Notes |
|---|---|
| `label` | optional caption; the editor starts with "Tide" |
| `unit` | the heights in `m` or `ft` (absent: `m`), "1.4 m" by `tideHeight()` |
| `hour12` | the times of highs and lows as "2:32 PM" (absent: 24-hour, "14:32") |
| `depth` | optional path of the water under the keel, m (the editor fills `environment.depth.belowKeel`): the keel and the seabed on the curve in shallow water (ADR-0058) |
| `speed` | optional path of the speed over ground, m/s (the editor fills `navigation.speedOverGround`): no keel while faster than 0.5 m/s (`TIDE_KEEL.maxSpeed`, about 1 kn); absent: not checked |
| `shallow` | m, above 0 and at most 100 (absent: 2, `TIDE_KEEL.shallow`): the keel shows when the least water under it in the next 18 hours would be under this |

- **What it shows:**
  - a caption with the label, and on the right the height now with a triangle up while the tide rises, down while it falls (`tideRising()`);
  - the curve from 6 hours back to 18 hours ahead (`TIDE_WINDOW`), now marked with a dashed line and a dot; the part behind now dimmer (colour) or dashed (black and white);
  - the times of the highs and lows on the curve, when it is tall enough;
  - the next high and the next low under it, sooner first: "High 14:32 2.1 m", or "H 14:32" on narrow tiles (`tideExtremeText()`).
- **Layout is the device's business** (`tideFit()` with `TIDE_FIT`, generated into `esphelm_sizes.h`):
  - Under a 40 px curve the tile shows the text only.
  - The two extremes share one row from 300 px wide, else take two; long text from 150 px (per text).
  - Times on the curve from a 90 px curve and a 160 px wide tile.
- **Times** are in the layout's `settings.timeZone`, as clocks are (ADR-0024).
- **Text** (`tideHeight()`, `tideTime()`, `tideExtremeText()` in `tide.ts`, mirrored by `esphelm_tide.h`, shared cases in `fixtures/tide.cases.json`).
- **The keel** (ADR-0058, `tideKeel()`, `tideKeelShown()`, `tideKeelText()`): the keel's level is the height now less the depth under the keel (the depth's mean over the last minute on the display). Assuming the boat stays where it is, the tile finds the least water under the keel until the curve's end and when the water first drops below the keel, from the levels and the extremes in time order. When that least water is under `shallow` and the boat is still, the curve's range takes in the keel's level, the keel is a line across the curve (warn colour, alarm when it would touch; solid in black and white), the seabed a band under it (muted; hatched in black and white), the curve below the line in the alarm colour (heavier in black and white), and on a curve tall enough for the times of the highs and lows "Least 0.4 m" or "Aground 14:20" ("Aground now") in the band. Not on text-only tiles. Hidden while the depth or the tide is stale.
- **Without a tide** covering now (no signalk-tides, no position or no station near, never fetched) the tile says "No tide"; without a clock "No clock". An answer older than 36 hours is drawn muted.

```json
{ "type": "tide", "id": "harbour", "x": 0, "y": 0, "w": 2, "h": 1, "unit": "ft", "hour12": true }
```

```json
{ "type": "tide", "id": "anchorage", "x": 0, "y": 0, "w": 2, "h": 2,
  "depth": "environment.depth.belowKeel", "speed": "navigation.speedOverGround", "shallow": 1.5 }
```

### Performance and tack tiles
Two sailing tiles that read a polar plugin's paths and the course API (ADR-0062). Neither keeps a polar; every path in `config` is optional, with the defaults below.

**`performance`**: the boat speed as a % of the polar, big, coloured by `zones` (value zones in %, open ends allowed; absent or empty: alarm under 85, warn under 95; the server's zones don't apply), with a bar under it, then the speed, VMG and true wind angle against their targets, and "Head up" or "Bear away" outside 2° of the target angle. `speedUnit`: `kn` (default), `mps`, `kmh`, `mph`.

| `config` field | Default |
|---|---|
| `ratio` | `performance.polarSpeedRatio` (the %; else `speed` / `polarSpeed`) |
| `polarSpeed` | `performance.polarSpeed` |
| `speed` | `navigation.speedThroughWater` |
| `targetSpeed` | `performance.targetSpeed` |
| `vmg` | `performance.velocityMadeGood` (else STW·cos TWA) |
| `targetVmg` | `performance.targetVelocityMadeGood` |
| `trueWindAngle` | `environment.wind.angleTrueWater` |
| `targetAngle` | `performance.targetAngle` |

**`tack`**: the heading after a tack (upwind, |TWA| < 90) or gybe, from the true wind direction and the beat or gybe angle exactly as the wind rose's laylines (SignalK's angle while fresh and plausible, else `fixedBeat`/`fixedGybe`). With an active waypoint, the way to the mark split along both tacks: "Layline 0.82 nm" with the time at the speed over ground and "then 2.1 nm on port"; "Laying the mark"; "Tack now" / "Gybe now" past the layline or under 30 s from it; "Mark downwind" / "Mark upwind" when it is behind both headings. "No waypoint" without one. `speedUnit` as above, `distanceUnit`: `nmi` (default) or `km`.

| `config` field | Default |
|---|---|
| `heading` | `navigation.headingTrue` |
| `trueDirection` | `environment.wind.directionTrue` |
| `beatAngle`, `gybeAngle` | `performance.beatAngle`, `performance.gybeAngle` |
| `waypointBearing` | `navigation.course.calcValues.bearingTrue` |
| `waypointDistance` | `navigation.course.calcValues.distance` |
| `speedOverGround` | `navigation.speedOverGround` |
| `fixedBeat`, `fixedGybe` | 45, 150 degrees (20–80, 100–175: `OUT_OF_RANGE`) |

- **Text and maths** (`polarPercent()`, `steerHint()`, `tackHeadings()`, `laylineLegs()`, `tackAdvice()` and the text functions in `sailing.ts`, mirrored by `esphelm_sailing.h`, shared cases in `fixtures/sailing.cases.json`).
- **Rows are the device's business** (`sailingRows()` with `SAILING_FIT`): their font is the largest at most 14 % of the content height whose line height fits 9 times in the width; rows are dropped (performance: VMG, the hint, the angle, the speed, the caption; tack: the mark, the leg after, the caption, the advice) while the big value would be under 36 px.
- Each row shows only while its values are fresh.

```json
{ "type": "performance", "id": "perf", "x": 0, "y": 0, "w": 1, "h": 2, "label": "Polar" },
{ "type": "tack", "id": "tack", "x": 1, "y": 0, "w": 1, "h": 2, "distanceUnit": "nmi",
  "config": { "fixedBeat": 42 } }
```

### Race timer tiles
A race start countdown and the start line from the [signalk-racer](https://github.com/gregw/signalk-racer) plugin (ADR-0063). The plugin keeps the timer and the line; the tile shows its `navigation.racing.*` values and sends its PUTs. On the display the countdown belongs to the runtime, not the tile: every race timer on a display shows the same, and it goes on when the page changes or the server is away.

- **`distanceUnit`:** `m` (default) or `ft`.
- **`sound`:** beep the countdown on a display with a speaker (a long beep each minute, short ones every 10 s in the last minute and every second in the last 10, the gun); default `true`.
- **No paths and no length:** signalk-racer's paths are fixed (`RACE_PATHS` in `race.ts`), and the countdown's length is its `timer` option. A `minutes` or `config` field is `UNKNOWN_FIELD`.
- **Buttons:** *Start* while idle, then *Sync* (signalk-racer rounds to the nearest minute), −1 / +1, *Reset* (`navigation.racing.setStartTime`); *Boat end* and *Pin end* set signalk-racer's starboard and port ends at the bow (`navigation.racing.setStartLine`), filled while it has them.
- **Rows:** the line ("Line 84 m" and the time to it, or "OCS 4 m" when `distanceStartline` is negative before the gun), the time to burn ("+2:37", "-0:12" when late, only while counting) and the favoured end from `stbLineBias` ("Boat +4 m", "Pin +12 m", "Square"). "No signalk-racer" while nothing is heard from it, "Ping both ends" until it has the line.
- **Text** (`countdownText()`, `raceBeep()`, `lineTexts()`, `burnText()`, `favouredText()` in `race.ts`, mirrored by `esphelm_race.h`, shared cases in `fixtures/race.cases.json`).
- **Rows are the device's business** (`raceRows()` with `RACE_FIT`): their font is the largest at most 9 % of the content height whose line height fits 14 times in the width, a button row 1.8 lines and at least 30 px; rows are dropped (the ping buttons, the favoured end, the burn, the line, the caption) while the countdown would be under 40 px. The Start / Sync row always stays. A display without touch leaves the ping buttons out.

```json
{ "type": "race_timer", "id": "race", "x": 0, "y": 0, "w": 2, "h": 2, "distanceUnit": "m" }
```

### Autopilot tiles
Shows the autopilot state, target and heading, with course and mode buttons that send PUTs (classic SignalK autopilot paths, as the legacy app). Safety rules: ADR-0011.

| Field | Notes |
|---|---|
| `label` | optional caption |
| `modes` | unique, from `auto`, `wind`, `route` (shown as AUTO, WIND, TRACK), in button order; default all three. STANDBY is always offered. A duplicate or unknown entry gives `INVALID_VALUE` (at `/modes` or at the entry). |
| `config.statePath` | default `steering.autopilot.state` (string; the mode buttons PUT their mode here, STANDBY puts `standby`) |
| `config.targetPath` | default `steering.autopilot.target` (radians, shown in degrees) |
| `config.adjustPath` | default `steering.autopilot.actions.adjustHeading` (PUT ±1 / ±10, degrees) |
| `config.headingPath` | default `navigation.headingMagnetic` (shown as HDG) |

Defaults are exported as `AUTOPILOT_DEFAULTS`. The device shows the buttons only when the tile's content box is at least `AUTOPILOT_FIT` (260×220 px, generated into `esphelm_sizes.h`); smaller tiles show status only.

### Hvac tiles
Heating or climate control through SignalK paths and PUTs (ADR-0053): a power switch, the current temperature, and − / + for a target temperature and/or a power level. Built for a diesel heater bridged to SignalK, and generic enough for an air conditioner, a fridge or a water heater. Colour displays only: the mono tile set doesn't list it in `hello.widgets` and shows its placeholder in its place.

| Field | Notes |
|---|---|
| `label` | optional caption |
| `powerPath` | required; a boolean (a number counts as on when not 0). A tap on the switch PUTs `true` / `false`. |
| `temperature` | DataItem, the current temperature, read only, shown large. Its `label` captions it. |
| `target` | a setpoint: `path`, `unit` (e.g. `degC`), `decimals`, `min`, `max` and `step` (> 0, default 1), all in the display unit. − / + move the shown number by `step` within `min`..`max`; one PUT, converted to SI (K), goes out a second after the last tap. |
| `level` | a setpoint like `target`, usually without a unit (a heater's power level 1..10) |
| `mode.path` | a string path, shown as buttons; a tap PUTs the option's `value` |
| `mode.options` | 2 to 4 `{ value, label?, adjusts }`. `value` is the path's value (ASCII, 1–32 characters, `INVALID_LABEL`); `label` the button text (default the value); `adjusts` the − / + row the mode shows: `target`, `level` or `none`. |
| `statusPath` | a text path shown under the temperature (a heater's phase), printable ASCII, at most 24 characters |

- **Which − / + row:** the current mode's `adjusts`; without modes, or while the mode is unknown, `target` if the tile has one, else `level` (`hvacAdjusts()` in `hvac.ts`).
- **Checks:** `min` < `max` (`INVALID_RANGE` at `/…/max`); at most `HVAC_MAX_STEPS` (1000) steps from `min` to `max` (`INVALID_RANGE` at `/…/step`); `step` > 0; fewer than 2 or more than 4 options are refused.
- **Text and arithmetic** (`hvacStep()`, `hvacDecimals()`, `hvacSetpointText()`, `hvacModeTitle()` in `hvac.ts`, mirrored by `esphelm_hvac.h`, shared cases in `fixtures/hvac.cases.json`): steps snap to the grid from `min` and are kept within the range; decimals are the setpoint's own, else as many as the step needs (0.5 → 1).
- **Confirmation:** a sent value stays shown in the accent colour until the path reports it (within half a step); a power, mode or setpoint PUT that nothing confirms within 5 s shows "!" and the reported value comes back.
- **Offline** (no SignalK stream): the controls don't react.
- **Size:** the device shows the switch, buttons and modes only when the tile's content box is at least `HVAC_FIT` (200×170 px, generated into `esphelm_sizes.h`); smaller tiles show status only (power, temperature, the target or level).
- **Defaults:** the editor's *Use the diesel heater* fills `hvacHeaterDefaults()`: paths under `environment.inside.heater` (`on`, `temperature`, `targetTemperature` 8..36 °C, `level` 1..10, `mode` level / automatic, `phase`).

```json
{ "type": "hvac", "id": "heater", "x": 0, "y": 0, "w": 1, "h": 1, "label": "Heater",
  "powerPath": "environment.inside.heater.on",
  "temperature": { "path": "environment.inside.heater.temperature", "unit": "degC", "decimals": 0, "label": "Cabin" },
  "target": { "path": "environment.inside.heater.targetTemperature", "unit": "degC", "min": 8, "max": 36 },
  "level": { "path": "environment.inside.heater.level", "min": 1, "max": 10 },
  "mode": { "path": "environment.inside.heater.mode", "options": [
    { "value": "level", "label": "Level", "adjusts": "level" },
    { "value": "automatic", "label": "Auto", "adjusts": "target" } ] },
  "statusPath": "environment.inside.heater.phase" }
```

### Settings
Display settings travel with the layout (one layout per display), so they're validated, cached and applied offline like the rest (ADR-0015). All fields are optional; defaults are exported as `SETTINGS_DEFAULTS`.

| Field | Default | Notes |
|---|---|---|
| `brightness.day` | 100 | backlight in %, 5–100, while the day or dark theme is shown |
| `brightness.night` | 30 | backlight in %, 1–100, while the night theme is shown |
| `startPage` | first page | page id shown at boot; must be a page of this layout (`UNKNOWN_PAGE`) |
| `autoTheme` | `off` | `sun`: the night theme while `autoThemePath` is `dusk` or `night` (`NIGHT_SUN_STATES`), else the day-side theme: day or dark as last picked on the display, or the layout's `theme` (day when that is `night`; ADR-0034). Without a value the layout's `theme` stays. |
| `autoThemePath` | `environment.sun` | set by the derived-data plugin (`dawn`, `sunrise`, `day`, `sunset`, `dusk`, `night`) |
| `screenTimeout` | 0 | seconds without a touch before the screen turns off, 0–3600; 0 = never. Displays apply at least 10 s. |
| `screenSaver` | `off` | what the screen shows after `screenTimeout` instead of turning off: `time`, `date` or `both`, faintly, on black (ADR-0024). Written like the layout's first clock tile (else 24-hour, weekday date). Until the display knows the time it goes dark as with `off`. |
| `screenSaverBrightness` | 30 | backlight in %, 1–100, while the screen saver shows. Some panels (the P4-86) are dark below about 30 %. |
| `rotation` | 0 | how the display is mounted: 0, 90, 180 or 270 degrees clockwise (ADR-0028). The display turns its picture and touch before it builds the page, and the layout is designed for the turned screen. Displays that can't turn (`capabilities.rotation` false or absent) ignore it. |
| `sound.volume` | 60 | speaker volume in %, 10–100, for touch clicks and alarm tones (ADR-0033). At least 10 %, so alarms stay audible. |
| `sound.touch` | true | a click when a button or tile is touched. Alarms sound when their notification's `method` contains `"sound"`, whatever this says. Displays without a speaker (`capabilities.sound` false or absent) ignore `sound`. |
| `sound.mute` | false | no sound at all (ADR-0047): no alarm tones, emergencies included, and no touch clicks; the alarm banner still shows alarms, and the footer shows a crossed-out speaker. Firmware without `capabilities.mute` refuses a layout with this field (`UNKNOWN_FIELD`) and keeps its last good one, so the editor writes it only when on and only for displays that report it. |
| `timeZone` | UTC | `{ name, posix }`: the IANA zone (`name`, `^[A-Za-z0-9_+/-]{1,64}$`) and its POSIX TZ rule (`posix`, `POSIX_TZ_PATTERN`, `INVALID_FORMAT` otherwise), see below |
| `clockPath` | `navigation.datetime` | where the display's clock comes from: an ISO 8601 date-time with a zone (a GPS gives it) |

Brightness needs a backlight the firmware can dim (`capabilities.backlight` in the hello); other displays ignore it.

**Time zones (ADR-0024).** SignalK has no time zone, and a display has no zone database, so the layout carries the zone as a POSIX TZ rule, which includes summer time, and the display follows it offline. The editor builds the rule from the browser's zone data (`posixTz()` in `clock.ts`) in the restricted form `localOffset()` reads:

```text
<+01>-1<+02>,M3.5.0,M10.5.0/3     standard name and offset (west positive), summer name, start and end rules
<+0530>-5:30                      a zone without summer time
```

Names are numeric in `<...>` (as the tz database writes them) or three or more letters. A rule `Mm.w.d[/time]` is the month, the week 1–5 (5: the last), the weekday 0–6 (Sunday 0) and the local time of the change (default 2:00). It matches the browser's zone for every IANA zone in 2026, and for every zone whose rules stay the same in later years. Morocco's summer time pauses for Ramadan, which a rule can't express, so it is right only for the year the editor built it in.

```json
"settings": { "timeZone": { "name": "Europe/Stockholm", "posix": "<+01>-1<+02>,M3.5.0,M10.5.0/3" },
              "screenTimeout": 300, "screenSaver": "both" }
```

## 3. Validation and error codes
`validateLayout(input)` returns `{ ok, value?, errors[] }`, with each error `{ pointer, code, message }`. `pointer` is an RFC 6901 JSON Pointer into the input. It works in two stages, and the **firmware mirrors both and logs the same codes**:

1. **Structure (JSON Schema).** Dispatches on `kind` / `widget` / `type`, so each problem is reported once, at the field that is wrong.
2. **Semantics** (only if the structure is valid). These are rules JSON Schema can't express.

| Code | Stage | Meaning |
|---|---|---|
| `INVALID_TYPE` | structure | wrong JSON type (e.g. layout is not an object) |
| `MISSING_FIELD` | structure | required field missing (pointer = the missing field) |
| `UNKNOWN_FIELD` | structure | field not allowed here (pointer = the extra field) |
| `INVALID_VALUE` | structure | not one of the allowed values (theme, zone state, rotation, …) |
| `OUT_OF_RANGE` | structure | number below/above its bound (x < 0, decimals > 6, …) |
| `INVALID_FORMAT` | structure | string doesn't match its format (fields without a more specific code) |
| `TOO_FEW` | structure | array shorter than allowed (fields without a more specific code) |
| `UNSUPPORTED_VERSION` | structure | `version` isn't 1; validation stops here |
| `NO_PAGES` | structure | `pages` is empty |
| `EMPTY_PAGE` | structure | grid page without tiles |
| `INVALID_ID` / `INVALID_LABEL` / `INVALID_PATH` | structure | primitive rule failed (§2) |
| `UNKNOWN_UNIT` | structure | unit not in `units.json` |
| `UNKNOWN_PAGE_KIND` / `UNKNOWN_TILE_TYPE` | structure | discriminator not in the catalog (`kind: "widget"` included, ADR-0010) |
| `UNKNOWN_SLOT` | structure | slot name not defined by the tile type |
| `DUPLICATE_ID` | semantic | page ids unique; tile ids unique **across the whole layout** (pointer = the second use) |
| `TILE_OUT_OF_GRID` | semantic | `x + w > cols` or `y + h > rows` |
| `TILE_OVERLAP` | semantic | tile shares a cell with an earlier tile (pointer = the later tile) |
| `INVALID_RANGE` | semantic | gauge/bar/engine (or an engine slot's) `min` is not below `max`; a centre-zero gauge/bar whose range doesn't cross zero; a graph with only one of `min`/`max`, or `min` not below `max` |
| `INVALID_ZONE` | semantic | zone `from` is not below `to`; a value or graph zone with neither `from` nor `to` |
| `ZONE_OUT_OF_RANGE` | semantic | zone outside `[min, max]` |
| `UNKNOWN_PAGE` | semantic | `settings.startPage` isn't a page of the layout |

**Device-only codes** (firmware parser, never produced by `validateLayout`):

| Code | Meaning |
|---|---|
| `INVALID_JSON` | the body isn't valid JSON (truncated, garbage, empty) |
| `CAPACITY_EXCEEDED` | the body, a string or the nesting depth exceeds the device's capacity guard, or memory ran out while building. See `docs/firmware-runtime.md`. |

The published JSON Schema carries an annotation keyword `errorCode` with the code for each constraint. It never affects validity, but a strict validator must be told about it: in Ajv, `ajv.addKeyword({ keyword: 'errorCode', schemaType: 'string' })`.

## 4. Units
SignalK values are SI. A tile's `unit` picks a display unit:

```
display = si × factor + offset, then wrapped into [min, max) if the unit has a wrap
```

A value within `1e-9 × span` below the upper wrap bound snaps to the lower bound, so 2π rad shows as 0°, not 359.999…°. Both implementations (`toDisplay` in TS, `esphelm::units::to_display` in C++) are generated from `units.json`, and both are checked against the same 59 cases in `fixtures/units.cases.json` on every `npm test`.

Angles have two display units: **`deg` wraps to 0..360** (headings, true wind direction) and **`deg180` wraps to −180..180** (apparent wind angle, negative to port).

| Quantity | SI | Display units (label) |
|---|---|---|
| speed | `mps` | `mps` (m/s), `kn` (kn), `kmh` (km/h), `mph` (mph) |
| angle | `rad` | `rad` (rad), `deg` (°, wrap 0..360), `deg180` (°, wrap −180..180) |
| angularVelocity | `radps` | `radps` (rad/s), `degps` (°/s), `degpm` (°/min) |
| temperature | `K` | `K` (K), `degC` (°C), `degF` (°F) |
| ratio | `ratio` | `ratio` (no label), `pct` (%) |
| frequency | `Hz` | `Hz` (Hz), `rpm` (rpm) |
| length | `m` | `m` (m), `km` (km), `nmi` (nm), `ft` (ft), `fathom` (fa) |
| volume | `m3` | `m3` (m3), `L` (L), `gal` (gal, US) |
| flow | `m3ps` | `m3ps` (m3/s), `Lpm` (L/min), `Lph` (L/h), `galph` (gal/h) |
| pressure | `Pa` | `Pa`, `hPa`, `mbar`, `bar`, `psi` |
| charge | `coulomb` | `coulomb` (C), `Ah` (Ah) |
| energy | `J` | `J`, `kWh` |
| power | `W` | `W`, `kW` |
| voltage | `V` | `V` |
| current | `A` | `A`, `mA` |
| time | `s` | `s`, `min`, `h` |

Each quantity in `units.json` also names the SignalK `meta.units` string it corresponds to (`signalk`: `m/s`, `rad`, `K`, `ratio`, `Hz`, `m`, `m3`, `m3/s`, `Pa`, `C`, `J`, `W`, `V`, `A`, `s`, `rad/s`). `quantityForSignalKUnits()` and `unitsForSignalKUnits()` use it, so the editor offers only the display units that fit a path.

v1 doesn't check that a tile's unit matches the path's quantity (e.g. `kn` on a temperature path). That needs the path's SignalK `meta.units`. The editor (Phase 4) only offers fitting units, but the validator itself doesn't enforce it.

## 5. Device `hello`
Sent by the device on boot and reconnect. Schema: `hello.schema.json`, validator `validateHello()`.

| Field | Notes |
|---|---|
| `deviceId` | hex + dashes; the same MAC-derived UUID used as the SignalK access-request `clientId` (ADR-0003) |
| `fw.version` | firmware version string |
| `fw.build?` | id of the running build, 64 lowercase hex characters (ADR-0036): the app descriptor's `app_elf_sha256` on ESP32, the sha256 of the program on the host build. An update is done when the display reports the target build |
| `schema.major` | highest layout major the firmware parses |
| `board` | board/model name |
| `display` | `width`, `height` (px), `rotation` (0/90/180/270), `kind?`: `color` or `mono` (black and white only, e.g. a reflective LCD; from the firmware's tile set, ADR-0035). Missing means `color`; colour firmware leaves it out, so plugins from before the field accept its hello |
| `widgets` | tile types this firmware renders |
| `fonts?` | semantic font sizes available |
| `fontLineHeights?` | line heights (px) of the fonts tile text can use, smallest first; the editor sizes its preview text from them (ADR-0017). Integers ≥ 1 |
| `digitFontLineHeights?` | the same for the digits-only fonts (glyphs `0123456789.-`), which only a value tile's number uses, while its text is numeric |
| `capacity` | `psram` (bool, required), `maxLayoutBytes?`, `freeHeapBytes?`; measured by the device |
| `capabilities` | `touch`, `put` (the token allows PUT), `backlight?` (the firmware can dim the backlight), `rotation?` (the firmware can turn the picture for `settings.rotation`; `display.width`/`height` are then as turned, and `display.rotation` says by how much), `sound?` (the display has a speaker: touch clicks and alarm tones, `settings.sound`), `mute?` (the firmware takes `settings.sound.mute`, ADR-0047), `ota?` (the firmware takes firmware updates from the plugin, ADR-0036; the editor offers *Update* only then) |
| `layoutEtag?` | ETag of the cached layout |
| `recovery?` | `skippedLayoutEtag`: a layout that crashed the display; refused until a changed one is sent (ADR-0013) |

### The plugin's answers
- **The hello response** is `{ state, versionPath, layoutEtag, security, history, forecast, tide }`. `history: true` means the display may ask for its recorded values from the server (ADR-0049); `forecast: true` that forecast tiles can ask for the forecast (ADR-0055); `tide: true` that tide tiles can ask for the tide (ADR-0057). Older plugins leave them out.
- **`HistoryBackfill`** (`history-backfill.schema.json`, `validateHistoryBackfill()`): the answer to `GET …/devices/:id/history/:key?windows=N`.

| Field | Notes |
|---|---|
| `key` | the series asked for (`historySeries()`): the tile id, or `<tile id>/<name>` for a wind rose value |
| `windows` | N windows of `HISTORY.windows` (10 min, 1 h, 6 h), shortest first. Each is exactly `HISTORY.points` (120) points, oldest first, the last one ending now. A point is `[mean, min, max]` in **SI** units, or `null` for a gap |

- **Angles** (a unit that wraps, `historyIsAngle()`; ADR-0052): the plugin asks the provider for samples and sends each point's circular mean, with min and max unwrapped around it, so they may lie outside a turn. The display wraps the mean into the unit's range and moves min and max by the same whole turns (`backfillPointToDisplay()` mirrors it).
- The display refuses the whole answer unless it's exactly this shape, with the asked key and N windows, finite JSON numbers, and at most `HISTORY.backfillMaxBody` (16 KiB). Cases shared with the firmware's parser are in `fixtures/history-backfill.cases.json`.

- **`Forecast`** (`forecast.schema.json`, `validateForecast()`): the answer to `GET …/devices/:id/forecast?days=N` (ADR-0055).

| Field | Notes |
|---|---|
| `updated` | when the plugin asked the provider, ISO 8601 |
| `days` | at most 7, in date order. Each day: `date` (`YYYY-MM-DD`, the forecast's local day); optional `icon` (one of the 13 weather icon names, picked by the plugin from the description with `forecastIcon()`), `text` (the description through `weatherDescription()`), and `low`, `high` (K), `wind`, `gust` (m/s), `dir` (rad, where the wind comes from), `rain` (m) |

- The display refuses the whole answer for anything else than this shape (an unknown icon, a number as text, text longer than 24 characters or not printable ASCII, more than 7 days, more than `FORECAST_FETCH.maxBody` (4 KiB)), and keeps the one it has. Fields it doesn't know are ignored. Cases shared with the firmware's parser are in `fixtures/forecast.cases.json`.

- **`Tide`** (`tide.schema.json`, `validateTide()`): the answer to `GET …/devices/:id/tide` (ADR-0057).

| Field | Notes |
|---|---|
| `updated` | when the plugin asked signalk-tides, ISO 8601 |
| `station`, `datum` | optional: the station's name (printable ASCII, at most 24 characters) and the datum the heights are above (`LAT`, `MLLW`, at most 8) |
| `start`, `step` | the time of the first level (ISO 8601) and the seconds between levels (60 to 3600; the plugin sends 900) |
| `levels` | 2 to 256 heights in metres; the plugin sends 241, from 12 hours before its now to 48 hours after |
| `extremes` | at most 16 highs and lows in time order: `{ time, level, high }` |

- The display refuses the whole answer for anything else than this shape (a level not a number, a bad time, a step out of range, more than `TIDE_FETCH.maxLevels` levels or `maxExtremes` extremes, more than `TIDE_FETCH.maxBody` (6 KiB)), and keeps the one it has. Fields it doesn't know are ignored. Cases shared with the firmware's parser are in `fixtures/tide.cases.json`.

## 6. Examples
See `packages/schema/fixtures/valid/`:
- `minimal.json`: one tile.
- `grid-2x2-values-480.json`: four speeds on a 480² screen.
- `mixed-720.json`: gauge, bar, value and switch, with multi-cell tiles.
- `three-pages-wind-rose.json`: a full-screen wind rose with three slots, a grid page, and a rose with empty slots.
- `rose-performance.json`: a full-screen rose with laylines (fixed angles 42/155), the waypoint and the target angle, and AWS and VMG in the centre.
- `legacy-port.json`: today's wind, grid, energy and engine apps, using their real SignalK paths.
- `multi-page-widgets-480.json`: every tile type over four pages, including a 2x2 and a 1x1 rose next to engine tiles.
- `rose-and-engine-720.json`, `two-roses.json`: roses sharing pages with other tiles and with each other.
- `autopilot.json`: a full-screen autopilot, one next to a rose, and a status-only one with custom modes and paths.
- `chart-page.json`: a page with a default chart tile filling it, an anchor page with every path set, and a value page.
- `battery.json`: a house battery with every value, a minimal one, and an inverted BMS in `ratio` (ADR-0046).
- `tank.json`: fresh water with every field, fuel in gallons, black water with high zones, ballast in blue in `ratio` with only a capacity (ADR-0067).
- `tide.json`: a wide tide tile, a 1x1 one (text only) and one in feet with 12-hour times (ADR-0057).
- `tide-keel.json`: two tide tiles with the keel on the curve, one with its own shallow limit (ADR-0058).
- `alarms.json`: a full-width alarms panel and a narrow one filtered to `notifications.electrical` without acknowledged alarms (ADR-0038).
- `chart-route.json`: a chart with the route on (the default), one with every route path set, and one with `route: false` (ADR-0037).
- `chart-orientation.json`: charts heading up, course up with its paths set, and north up (ADR-0060).
- `chart-tiles.json`: a 2x2 chart beside a wind rose and a 1x1 chart of the same chart (they share their map tiles), and a value page.
- `settings.json`: every display setting, with the second page as start page.
- `position.json`: the four position formats, one with custom decimals.

Starter layouts are in `packages/schema/templates/` (exported as `TEMPLATES`). Ids ending in `-720` are denser layouts for larger displays. *Passage* uses only the tiles a black-and-white display renders (value, bar, position, clock), on a 400×300 screen.

The invalid examples in `fixtures/invalid/` each break one rule and list the expected `{ code, pointer }`.

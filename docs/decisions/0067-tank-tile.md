# ADR-0067: Tank tile

Status: **Accepted** (2026-12-31)

## Context
- **Before:** a tank level was a `bar` or a `gauge` (the engine template's fuel slot, a bar in a grid). Nothing showed what a tank held at a glance, or its volume, and a full waste tank needed zones the other way round from a fuel tank's.
- **SignalK's paths:** a tank lives under `tanks.<fluid>.<id>`, with `<fluid>` one of SignalK's tank types (`freshWater`, `wasteWater`, `blackWater`, `fuel`, `lubrication`, `liveWell`, `baitWell`, `gas`, `ballast`):
  - `currentLevel` (ratio);
  - `currentVolume` and `capacity` (m3);
  - `name` (text).
  - Senders differ: some publish only the level, some the level and volume, many the capacity once.
- **The look asked for:** like a tank screen of a commercial monitor: each tank a tall column filled in the fluid's colour, the % large over it, its name above and its volume below.

## Decision
- **One tank per `tank` tile**: a column filled from the bottom to the level, thin rules above and below it in the fill's colour, the level large over it with its unit under the number, the label above and the volume below. Several tanks are several tiles side by side; a *Tanks* starter layout puts three in a row.
- **The tile's own DataItem is the level.** Zones, the server's zones (ADR-0020) and history (ADR-0018) work as on a battery tile (ADR-0046). The fill uses the SignalK ratio, whatever the display unit.
- **Colour by what the tank holds.** `fluid` (absent: from the path) picks one of ten colours defined once in `tank.ts` (`TANK_COLORS`) and mirrored by `esphelm_tank.h`: fresh water teal, waste brown, black water dark brown, fuel orange, others their own, unknown grey. A `color` name overrides it.
  - **Red is left to the alarm zone**, so a full waste tank stands out from a normal one.
  - Warn and alarm fill with the zone's colour **and frame the column**, since fuel orange and the warn amber are close.
  - At night every normal fill is the text red, as on every tile.
- **Zones by fluid, from the editor.** `tankZones(fluid)`: alarm below 10 %, warn to 25 % for fresh water, fuel, lubrication and gas; warn from 75 %, alarm from 90 % for waste and black water. Stored in the layout like any zones; the firmware knows nothing about fluids beyond colours.
- **The volume**: `volume` (currentVolume) while fresh, else level × `capacityPath`. The capacity is taken from its first value and never goes stale: SignalK sends it rarely.
- **Text over the fill** is black or white by the fill's brightness (`textOnFill()`, black at night), drawn by a second pair of labels inside the fill, which clips them: the number changes colour where the level crosses it, with no per-pixel work.
- **Explicit paths, filled by the editor**, as for batteries: the drawer lists the server's tanks and fills SignalK's paths for the one picked; the fluid, label and zones follow when they were the old tank's defaults.
- **Rows defined once**: `tankRows()` and `TANK_FIT` (the column at most 80 % of its height wide, centred; the volume then the label dropped below 48 px), mirrored in `esphelm_tank.h`; `fixtures/tank.cases.json` proves they agree. The two tile sets share `tank_values.h`.
- **Black and white** (ADR-0035): the column outlined and filled in the ink, the number in the page colour on the fill; warn a heavy frame, alarm an inverted tile; no fluid colours, no history popup.
- **A base tile**, not one of the specialist group (ADR-0064): every boat has tanks, so the C3 build has it too.

## Consequences
- **Memory:** 11 LVGL objects per tile in both sets, no allocation per update. Value changes resize the fill and move the two clipped labels; nothing is laid out again.
- **Older firmware** refuses a layout with a tank tile (`UNKNOWN_TILE_TYPE`), and the editor warns that the display's firmware can't show it.
- **Not covered:**
  - several tanks in one tile, sharing one heading (several tiles do it);
  - the tank's `name` path as its label (the editor writes the fluid's name; the label is editable);
  - a time until empty or full (SignalK has no standard path for it).

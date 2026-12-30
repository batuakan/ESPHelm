# ADR-0064: Specialist tiles as an optional group

Status: **Accepted** (2026-12-29)

## Context
- **The C3's flash is full:** the C3 compile check has 1.8 MB for the program (two OTA slots in 4 MB). On `main` before the race timer it was at 99.4 % (1,824,424 of 1,835,008 B). The race timer (ADR-0063) took it over by 6,352 B.
- **Every new tile costs flash on every board.** The other boards have room (CYD 92 %, the S3 and P4 boards under 25 %). The C3 is the design floor, and a small round screen with no PSRAM, where specialist tiles matter least.
- **Leaving tiles out one at a time doesn't scale:** an option per tile adds a switch to every board's YAML with each new tile.

## Decision
- **One group:** the colour tile set takes `extra_tiles:` (default `true`). With `false`, the build leaves out `weather`, `forecast`, `tide`, `performance`, `tack`, `hvac` and `race_timer`: their code (`USE_ESPHELM_EXTRA_TILES` around each tile's file and its factory case) and their names in the hello.
- **The base:** `value`, `gauge`, `bar`, `switch`, `position`, `wind_rose`, `autopilot`, `graph`, `heading_tape`, `clock`, `engine`, `alarms` and `battery`. These are the instrument basics. `chart` stays PSRAM-only (ADR-0030), as before.
- **Nothing new for the plugin or the editor:** both already go by the hello's `widgets`. The plugin refuses a layout with a tile the display doesn't list. The editor's library offers only those, and an import names the others.
- **The C3 compile check** sets `extra_tiles: false` and keeps its larger fonts (14 to 56 px, digits 80 and 112).
- **New tiles:** a tile for a specialist use joins the group, not the base, unless it is an instrument basic.
- **The mono tile set has no such option:** its one board (the RLCD) has 8 MB of flash.

## Consequences
- **C3:** flash 1,747,434 of 1,835,008 B (95.2 %), about 86 KB free, against 99.4 % on `main` before the race timer.
- **The runtime keeps its part of these tiles:** forecast and tide fetching, the race timer's state and its flash slot. Each only runs when a layout has the tile, and a C3 layout can't have one. Gating these too would save more, at the cost of `#ifdef`s through the runtime.
- **The editor's previews keep every tile:** the preview modules are built with the option on.
- **Not on hardware:** there is no C3 board yet. The option and the hello list are checked by the compile and by `packages/plugin/test/demo.test.ts`, which reads both lists from the C++ source.

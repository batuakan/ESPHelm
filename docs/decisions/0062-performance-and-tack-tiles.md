# ADR-0062: Performance and tack tiles

Status: **Accepted** (2026-12-25)

## Context
- **What a sailor asks, racing or cruising:**
  - "Am I as fast as the boat can be here?"
  - "Which way should I steer to reach the target angle?"
  - "Where will I head after the tack, and when should I tack for the mark?"
- **What ESPHelm had:** the wind rose draws laylines, the waypoint and the target angle (ADR-0029). Numbers such as VMG or target speed fit in its slots, but only as plain values, with no comparison against the target and no advice.
- **Where the numbers come from:** polar plugins publish them. signalk-polar-performance-plugin, for one, publishes:
  - `performance.polarSpeedRatio`, `polarSpeed` and `targetSpeed`;
  - `velocityMadeGood` and `targetVelocityMadeGood`;
  - `targetAngle`, `beatAngle` and `gybeAngle`.

  The course API gives the waypoint's bearing and distance. Many boats run no polar plugin.

## Decision
Two tiles, both reading SignalK paths only. ESPHelm keeps no polar of its own; the display computes only what needs none.

### `performance`
- **What it shows:**
  - the boat speed as a % of the polar, big, with a bar under it;
  - rows for the speed, the VMG and the true wind angle, each against its target;
  - a steering hint: "Head up" or "Bear away".
- **The %:** SignalK's ratio; else the speed divided by the polar speed.
- **Zones:** the % is coloured by `zones`, in %. Absent or empty means alarm under 85 and warn under 95. The server's zones don't apply: the % is not one path's value.
- **The hint:** heading up lowers |TWA|, upwind and downwind alike. So the hint is "Head up" when |TWA| is over the target by more than 2°, and "Bear away" when it is under by more than 2°. This is the same reading as the rose's target bar.
- **Without a polar plugin:** the tile still shows the speed, the true wind angle and a VMG worked out as STW·cos(TWA). The targets show nothing, and the % shows "--%".
- **Settings:** every path is optional in `config`; the defaults are the plugin's paths (`PERFORMANCE_DEFAULTS`). `speedUnit` can be kn, m/s, km/h or mph.

### `tack`
- **The heading after a tack (upwind) or a gybe (downwind)**, big. It comes from the wind rose's own laylines (`roseLaylines()`):
  - SignalK's beat or gybe angle while it is fresh and plausible, else `fixedBeat`/`fixedGybe`;
  - upwind while |TWA| < 90.

  So the tile and the rose always agree. `performance.tackTrue` is not used, to keep one source.
- **With an active waypoint:** the way to the mark is split into a leg on this tack's heading (*a*) and one on the other tack's (*b*): `a = D·sin(BTW−H2)/sin(H1−H2)`, `b = D·sin(H1−BTW)/sin(H1−H2)`. From the two legs:
  - **Sail on:** "Layline 0.82 nm, 6 min" (the time from SOG, none below 0.25 m/s), then "then 2.1 nm on port".
  - **Laying the mark:** b < 0, so the mark is on or below this tack's heading.
  - **"Tack now" / "Gybe now":** past the layline (a < 0), or under 30 s from it. It stands out in the warn colour, or inverted on mono.
  - **"Mark downwind" / "Mark upwind":** the mark is behind both headings.
- **Without a waypoint:** "No waypoint", with the heading after the tack still shown.
- **Without a fresh heading or true wind:** "--" throughout, because stale advice is worse than none (ADR-0029).
- **Settings:** `speedUnit`, `distanceUnit` (nm or km), the paths in `config` (`TACK_DEFAULTS`: the rose's, plus the course API's distance and SOG), and the fixed angles.

### Shared
- **One definition of the maths, text and rows:** `packages/schema/src/sailing.ts`. `esphelm_sailing.h` mirrors it, and `fixtures/sailing.cases.json` proves they agree, through a g++ test.
- **Fitting the rows:** they drop by height as the battery's do (`sailingRows()`, `SAILING_FIT` generated into `esphelm_sizes.h`). The big value keeps at least 36 px.
- **Rows of two texts** ("STW 6.4" and "tgt 6.6 kn", "Layline 1.8 nm" and "17 min") drop the right text when the two would touch in a narrow tile (`show_row()` in the runtime), so they never overlap.
- **One value class for both tile sets:** `sailing_values.h` handles the paths, stale values and the texts. `widget_sailing.cpp` (colour) and `mono_sailing.cpp` only draw.
- **Mono:** the %'s zone shows as the tile's frame (warn heavy, alarm inverted), as on the other mono tiles; "Tack now" is an inverted band.

## Consequences
- **Memory:** 12 LVGL objects per performance tile and 9 per tack tile, no allocation per update. Texts are recomputed at most 4 times a second and once a second for stale values; nothing is laid out again.
- **Older firmware** refuses a layout with these tiles (`UNKNOWN_TILE_TYPE`), and the plugin doesn't send one to a display whose `hello.widgets` lacks them.
- **Not covered:**
  - tide and leeway corrections on the laylines;
  - a polar kept in the layout;
  - target speed as a graphic;
  - start line and race timer (signalk-racer publishes those; a later tile).

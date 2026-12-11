# ADR-0051: The wind rose's and the engine's size tiers follow the display's fonts

Status: **Accepted** (2026-12-11)

## Context
- **Fixed pixel tiers:**
  - the wind rose draws its compass card, heading and corner values from 260 px (`WIND_ROSE_FIT.full`) and its centre values from 150 px (`compact`; ADR-0010);
  - the engine tile draws its three small gauges and its corner values from 260 px (`ENGINE_FIT.slots`) and its labels from 160 px (ADR-0032).
- **Set for one font size:** the numbers were chosen on the 480x480 builds, whose smallest font has a line height of 26 px.
- **Small screens never reach them:** on a 320 px high screen (WT32-SC01, 480x320) a tile spanning the whole height has about 248 px of content after the footer and padding. A wind rose there never shows its corner values, nor an engine its gauges, however the grid is set. The same holds for the CYD (320x240).
- **Those screens have small fonts:** the CYD's and the WT32-SC01's smallest font has a line height of 14 px, about half the 480 builds'. What a tier draws (text in the ladder's fonts, boxes checked against the ring or arc) fits in proportionally less room.
- **Precedent:** the black-and-white engine tile already shows its small gauges from 180 px (ADR-0040).

## Decision
- **The tiers scale with the display's smallest full font:** `fitPx(px, line) = min(px, round(px × line / 26))`, with `line` the smallest line height of the display's font ladder (the first of `hello.fontLineHeights`, `Fonts::smallest_line()` on the display).
  - Defined once in `packages/schema/src/tiles.ts` (`FONT_FIT`, `fitPx`), generated into `esphelm_sizes.h` (`FONT_FIT_REFERENCE_LINE`, `fit_px`). `packages/schema/test/fontFit.test.ts` compiles the C++ and checks that both agree.
- **Never larger:** the `min` keeps every tier on the 480 and 720 builds (smallest fonts 26 and 33 px) as it was. Their layouts and goldens don't change.
- **Applies to:**
  - the wind rose's `full` and `compact` tiers in both tile sets (the corner values follow the full tier in colour and the compact tier in mono, as before);
  - the colour engine's `slots` and `labels`.
- **Not applied:**
  - the mono engine, which has its own tiers (ADR-0040) chosen for its 400x300 display;
  - the other tiles' tiers (autopilot, chart, graph, alarms): no display was found lacking there.
- **Resulting tiers:**

  | Smallest font | Displays | Rose full / compact | Engine slots / labels |
  |---|---|---|---|
  | 14 px | CYD, WT32-SC01 | 140 / 81 | 140 / 86 |
  | 19 px | 400x300 black and white | 190 / 110 | (own: 180 / 160) |
  | 26 px, 33 px | 480x480, 720x720 | 260 / 150 | 260 / 160 |

- **The editor** uses the same rule with the display's reported ladder: the wind rose's size hint and preview (`roseTier(px, fontLines)`), the engine's preview and its drawer text (`engineFit(fontLines)`), so the empty corners' *+* show where the display draws corner values.

## Consequences
- **Small displays draw more:** a full-height wind rose or engine tile on a 480x320 or 320x240 screen now shows corner values, and the engine its small gauges. Each corner value still shows only where its box clears the ring or arc, so tight tiles drop them as before.
- **Changed renders:** the SDL goldens of the CYD-font and black-and-white builds with a wind rose or engine tile in the new range were re-recorded and reviewed.
- **Older firmware** keeps the fixed tiers. The editor, which follows the new rule, may then show corner *+* on a small display where its firmware won't draw them until it is updated.
- **Cost:** none in memory; one inline function.

# ADR-0060: Heading up and course up on the chart tile

Status: **Accepted** (2026-12-19). Extends ADR-0030 and ADR-0059.

## Context
- **North up only:** the chart tile has always been north up. Most people steering want the map ahead of the boat to be up, as on a chartplotter: heading up, or course up for a steadier picture.
- **Map tiles are square images:** the store keeps 256 px RGB565 map tiles. LVGL's software renderer can rotate an image (`lv_draw_image` `rotation`), but rotating each tile on its own leaves hairline seams, because every tile's edges are antialiased against the background.
- **Rotation costs time:** the software transform touches every pixel of the view on each redraw, and a compass value arrives many times a second.

## Decision
**Three orientations:**
- **Values:** `ChartTile.orientation`: `north` (the default), `heading` or `course`.
- **New paths:**
  - `config.cogPath`, default `navigation.courseOverGroundTrue`;
  - `config.sogPath`, default `navigation.speedOverGround`.
- **Subscribed always:** a chart subscribes to both paths, so course up can be picked on the display at any time.

**Picked in the editor, changed on the display:**
- **Editor:** sets each tile's orientation.
- **Compass button:** a fourth button, top left, cycles north → heading → course. It shows a north needle turned with the map and the mode's letter (N, H, C; the fonts are ASCII).
- **Where the choice is kept:** in the shared map tile store per tile id, so it lasts across page changes until a new layout arrives. It isn't saved in flash; a restart brings back the layout's choice.
- **Small charts:** below `CHART_FIT.buttons` there's no button, only the needle while turned.

**When it turns:**
- **Heading up:** follows the heading while it's fresh.
- **Course up:** follows COG while it's fresh, and holds its angle below 1 kn over ground (COG wanders when the boat is stopped).
- **Missing value:** without a fresh value the chart shows north up. The letter is muted and the position line says "no heading" / "no course".
- **Throttled:** the map turns once the direction moved 2° or more, at most every 250 ms (`turn_due` in `esphelm_chart_view.h`), so a compass wandering by a degree doesn't redraw the map.
- **Held while touched:** while a finger drags or pinches, the map doesn't turn.

**How it's drawn: one map buffer.**
- **Composing:** a turned chart first draws its map tiles and the missing-tile grid north up into one RGB565 buffer, through a hidden `lv_canvas` layer. The buffer is square, the view's diagonal on a side, so the turned view has no empty corners.
- **Drawing:** the buffer is then drawn onto the view in one `lv_draw_image` pass, rotated about its middle and scaled by a pinch.
- **No seams:** one image, so there are no seams.
- **When it's redrawn:** only when the map changes (a tile arrives, a pan, a zoom, the vessel moves), not when only the heading changes.
- **During a pinch:** the buffer isn't redrawn. It's drawn scaled and moved to where its middle now is.
- **North up is unchanged:** north up draws the tiles straight from the store as before. The buffer is allocated only while turned and freed in north up.
- **No memory:** if the buffer can't be allocated, the chart shows north up with a warning in the log.

**The overlay turns with the map:**
- **Positions:** `view_point_()` turns them about the middle of the view, so the anchor ring, route, waypoint and edge arrows follow.
- **The vessel:** its arrowhead points along the heading as seen on the turned map (up when heading up).
- **Fingers:** a drag and a pinch's midpoints are turned back into map directions, so the map still moves with the finger.
- **Fetching:** a turned chart fetches the tiles of the circle around the view.
- **The maths:** the turning maths (`to_screen`, `to_map`, `turn_due`, `course_hold`) are in `esphelm_chart_view.h`, tested with g++.

**Test hook:** `tap("orientation")` presses the compass button.

## Consequences
- **Memory:** a turned chart costs one buffer of side² × 2 bytes in PSRAM, about 0.9 MB at 480×480 and 2 MB at 720×720. Charts are PSRAM-only already.
- **Redraw cost:** a turned chart redraws through LVGL's software image transform: the whole view, up to four times a second while the heading changes. This was checked on the desktop only. Smoothness on the P4 and the S3 is in the hardware checks (`docs/firmware-runtime.md`).
- **Older firmware:** it ignores `orientation` and the new paths and shows north up.
- **The editor preview** turns the map by the live heading or COG and draws the compass button.

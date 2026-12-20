# ADR-0059: Pan and pinch the chart tile

Status: **Accepted** (2026-12-19). Extends ADR-0030. Turned heading up or course up: ADR-0060.

## Context
- **Always centred:** the chart tile follows the vessel. There's no way to look at the harbour ahead, the anchorage behind the point or the rest of a route.
- **Zoom by buttons only:** + and − are the only way to zoom, where a phone has taught everyone to pinch.
- **One finger for LVGL:** ESPHome's LVGL integration hands LVGL only the touchscreen's first finger (`LVTouchListener::update` uses `tpoints[0]`), so LVGL never sees a pinch.
- **Slow tiles:** map tiles come from the plugin one at a time, converted to RGB565. Until a tile arrives, its square shows only the tile's background. While dragging, nothing on an empty background shows how far the map moved.

## Decision
**A drag pans the chart.**
- **Where it's kept:** the middle of the view is held as a position, so zooming while panned keeps the same place in the middle.
- **Main loop:** the LVGL press events only add up the finger's movement, and `tick()` moves the view.
- **Drawing while dragging:** redrawn every 30 ms instead of every 250 ms.
- **Fetching:** no tiles are asked for while the finger is down, so tiles only passed over aren't fetched. On release, the tiles nearest the new middle come first.
- **Not on small charts:** only charts with zoom buttons (`CHART_FIT.buttons`, 200 px) pan, so the way back is always on screen.

**Missing tiles are drawn as an empty grid:** each covered map tile the store doesn't have, not yet loaded or not in the chart, is an empty square with its top and left edges in the muted colour. The squares move with the finger, and the tiles fill them in as they arrive.

**Two fingers pinch to zoom.**
- **Getting both fingers:** the runtime registers its own listener on the board's touchscreen (`Touchscreen::register_listener`, public ESPHome API). The listener is found from the config like `lvgl:` for rotation, so the board YAMLs don't change. It keeps the first two fingers in `Fingers` (`widgets.h`), turned with the layout's rotation through `LvglComponent::rotate_coordinates`, as ESPHome's own listener does. The chart reads them in `tick()`.
- **Which boards:** the GT911 boards (P4, Guition, Waveshare S3-Touch-LCD-4) report up to five fingers, the WT32-SC01's FT6336 two. The CYD's resistive panel reports one, so it zooms with the buttons only.
- **Starting:** a pinch starts when two fingers land on a visible chart at least 20 px apart.
- **During the pinch:**
  - The map is drawn scaled by the ratio of the finger distance to the start: tiles through LVGL's image scaling, and the grid and the overlay through the same scale.
  - No tiles are fetched, and LVGL's single pointer doesn't pan.
  - So that a finger landing a moment before the other doesn't pan first, a drag only starts after 8 px.
- **Ending:** when fewer than two fingers remain, the chart takes the nearest whole zoom level (`round(zoom + log2(scale))`, 1–20). The maths is in `esphelm_chart_view.h`, tested with g++.
- **Where it zooms:**
  - A chart following the vessel, or too small to pan, zooms about the vessel and keeps following.
  - A panned chart zooms about the fingers, and moving them pans too: the map point under them stays under them.

**Getting back to the vessel:**
- **Button:** while panned, a third button under − shows the vessel's arrowhead, drawn since the fonts have no symbols. It centres the chart on the vessel.
- **Auto-return:** a panned chart returns by itself after 2 minutes without a touch, so a display left panned doesn't hide the boat.
- **Anchor alarm:** an anchor alarm that starts while panned centres the chart at once, showing the vessel and its ring.
- **Not kept:** the pan is display state, not part of the layout. A new layout or a restart shows the vessel.

**While panned:**
- **The vessel:** drawn where it is. Off screen, a red arrow at the edge points to it.
- **The waypoint line:** runs from the vessel itself.
- **The position line:** shows the middle of the view and its distance from the vessel ("view 0.8 nm").

**Test hooks:**
- `tap("pan:<dx>,<dy>")` pans as a drag of that many pixels.
- `tap("centre")` presses the button.
- `tap("pinch:<scale>")` pinches about the middle; `pinch:<scale>:hold` and `pinch:end` hold one for a screenshot. `ESPHELM_TEST_PAN_RETURN_MS` shortens the return for the SDL e2e.

## Consequences
- **No schema change:** older layouts and the editor are unaffected. The editor's chart preview doesn't pan.
- **Memory:** a few numbers per chart. The grid is drawn rects, with no new buffers.
- **Pictures change where tiles were missing:** an unknown chart, or tiles still loading, now show the grid.
- **Redraw cost while pinching:** the tiles are drawn through LVGL's software image transform, slower than plain copies.
- **Redraw cost while dragging:** up to 16 tile images every 30 ms at 720×720 from PSRAM. Checked on the desktop only; the P4 check is in `docs/firmware-runtime.md`.

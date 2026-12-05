# ADR-0048: The editor previews with the display's own code

Status: **Accepted** (2026-11-30). Reverses open question 7 ("start HTML, verify with SDL").

## Context
- **Before:** the editor drew every tile in TypeScript (`Previews.tsx` and friends, about 3,000 lines), while the display draws it in C++.
  - Geometry was mirrored in both, kept in step by shared fixtures: `windRose.ts`, `engine.ts`, `battery.ts`…
  - Every new tile was written twice, and the preview only approximated the display: fonts, rounding, what fits.
- **The trial** (`docs/wasm-preview-trial.md`) compiled the firmware's parser, renderer and colour tile set to WebAssembly unchanged, with LVGL and the fonts ESPHome rasterises:
  - pixel-identical to seven SDL goldens;
  - about 300 KB compressed;
  - a page built in under 10 ms on the owner's phone.

## Decision
- **The editor's page preview is drawn by the firmware's own code.** It's compiled to WebAssembly from:
  - `layout_parser`, `renderer`, `widget_base`, `value_history`, `alarms`, `chart_store` and the tile set;
  - ESPHome's font class and the fonts of an SDL build;
  - LVGL as fetched for that build.

  `firmware/preview/harness.cpp` fills the tiles' inputs as `EsphelmRuntime::build_page_()` does, and draws into a framebuffer the editor copies to a canvas.
- **One module per font set.** Each is built from the SDL build with those fonts (`firmware/preview/build.sh`):

  | Module | SDL build | Displays |
  |---|---|---|
  | `color-480` | `esphelm_sdl.yaml` | Guition, Waveshare S3 LCD 4, other 480×480 |
  | `color-720` | `esphelm_sdl_720.yaml` | P4-86, 1280×800 |
  | `color-cyd` | `esphelm_sdl_cyd.yaml` | the CYD (320×240) |
  | `mono-400` | `esphelm_sdl_mono.yaml` | black and white, mono tile set, each pixel thresholded as `esphelm_mono.h` does |

- **The editor picks a module by font metrics.** A display uses the module whose `kind` and font line heights equal what it reports in `hello` (`fontLineHeights`, `digitFontLineHeights`, `display.kind`). The module lists them in `manifest.json`, read from the module itself. The module is set up at the display's size after rotation, so any screen size works with its font set.
- **The module gets what the display gets:**
  - the layout, through the display's own parser; a refused layout is shown as refused;
  - the values on the page;
  - the server's zones, applied by the shared `esphelm_apply_zones.h` (moved out of the runtime, no change in behaviour);
  - which values record, from the shared `esphelm_history_series.h` (also moved out), so recording tiles carry the display's history mark;
  - the server's notifications, into the display's alarm table (`AlarmBanner::on_value`), so alarms tiles list them with their ACK buttons as on a display that reaches the plugin;
  - the clock;
  - whether the footer is shown (`capabilities.touch`) and whether the display has a speaker (`capabilities.sound`: a muted layout shows the crossed-out speaker).
- **Editing lies over the canvas.**
  - The editor's grid is placed over the page area the renderer reports, with its 8 px padding and gaps.
  - Its tiles become transparent; selection, problems, dragging, resizing and slot taps work as before.
  - **Exceptions:** chart and graph tiles keep their HTML preview over the canvas. The editor has the map tiles and recorded values, and the module has neither.
- **The HTML preview stays as the fallback:**
  - when no module matches the display;
  - when the module fails to load (no WebAssembly);
  - while the layout is refused during editing;
  - in the unit tests (jsdom).
- **Built modules are committed**, like the generated units.
  - `npm run generate:preview` rebuilds them; it needs ESPHome and Emscripten 4.0.10.
  - The build maps paths away (`-ffile-prefix-map`), so CI rebuilds them and fails when they differ.
  - `firmware/test/preview.wasm.test.ts` renders goldens through the committed modules and compares them with the SDL goldens.

## Consequences
- **What you see is what the display draws:** same fonts, same rounding, same "what fits". A new tile is drawn once, in C++.
- **Size:**
  - About 3 MB raw in git per regeneration: 480 838 KB, 720 1.09 MB, CYD 639 KB, mono 528 KB, plus 11 KB of JavaScript each.
  - The browser downloads only the display's module, about 300 KB compressed.
- **Builds:**
  - Emscripten is needed only to change the modules.
  - The SDL builds provide LVGL and the fonts, so regenerating starts with ESPHome compiles.
- **Firmware versions:** the preview shows the firmware in the repository. A display on older firmware may draw differently until it's updated.
- **Not in the module yet:**
  - recorded values for graph tiles and the history popup (which values record is known: `esphelm_history_series.h`, shared, gives the tiles their history mark);
  - map tiles for chart tiles;
  - the alarm banner.
- **Later:** the HTML previews and their mirrored TypeScript helpers can go once the canvas has been used for a while.

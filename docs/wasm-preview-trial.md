# WebAssembly preview trial

Status: trial done (2026-11-30), measured on a phone too. No decision yet.

## Question
Could the editor preview layouts with the display's own drawing code, compiled to WebAssembly, instead of drawing each tile again in TypeScript?

Today every tile exists twice:
- in C++ on the display;
- in the editor's previews, about 3,000 lines with their helpers, plus geometry kept in step by shared fixtures.

Open question 7 in CLAUDE.md chose "start HTML, verify with SDL".

## What was built (`tools/wasm-preview/`, now `firmware/preview/`)
- **`build.sh`** compiles these into one module, `dist/esphelm_preview.{js,wasm}`, with Emscripten 4.0.10 (`~/emsdk`, outside the repo):
  - LVGL 9.5.0 and ArduinoJson, as fetched for the SDL build;
  - the runtime's `layout_parser`, `renderer`, `widget_base`, `value_history`, `alarms` and `chart_store`;
  - every `.cpp` of `esphelm_tiles_color`;
  - ESPHome's font class, and the fonts ESPHome rasterised for the 480×480 SDL build (`extract_fonts.py`).
- **`harness.cpp`** fills the tiles' inputs as `EsphelmRuntime::build_page_()` does, and draws into a memory framebuffer. Its API:
  - `ep_init(w, h)`;
  - `ep_set_layout(json, page, theme)`: the display's own parser; a refused layout returns the parser's error code;
  - `ep_set_value(path, json)`;
  - `ep_frame(ms)`: returns RGBA for a canvas.
- **`index.html`:** a test page with the starter templates, plausible values, a theme switch and a broken layout.
- **`render.mjs`:** the same module under Node, writing PNGs.

## Results
| | |
|---|---|
| Firmware source changes | **none**. Five small stand-in headers for `esphome/core` (`millis()`, logging, `ConstVector`) |
| Module size | `.wasm` 849 KB raw, **349 KB gzip, 289 KB brotli**; `.js` 13 KB (4 KB gzip). Includes all colour tiles and seven 480 fonts (digits up to 192 px) |
| Memory | 16 MB WebAssembly heap reserved, never grew |
| Fidelity | **pixel-identical** to seven SDL goldens: 0.0 % of pixels changed at the e2e tolerance (`compare_images.py`): `03-live-values`, `05-multi-mixed`, `06-multi-wind`, `07-multi-engine`, `09-multi-helm` (wind roses, autopilot), `30-value-colors-day`, `31-value-colors-night` |
| Desktop Chrome | module loaded and started in 122 ms; a page built in 8–23 ms; first frame 7–37 ms |
| Chrome, CPU slowed 4× | started in 237 ms; a page in 17–93 ms; first frame 21–111 ms |
| Live updates | 2.3 ms per frame (Node, laptop) with two values changing on the helm and wind pages |
| Refused layout | shows the display's own refusal, e.g. "Layout refused / MISSING_FIELD at /id" |
| Phone (the owner's, over the LAN) | started in 107 ms; a page built in 3–9 ms; first frame 5–15 ms (whole milliseconds: phone browsers round their timers) |

### Two findings along the way
- **The byte swap:** the SDL build's `lv_conf.h` has `LV_COLOR_16_SWAP 1`. LVGL 9.5 still honours it and swaps each flushed area in place for the panel. In a framebuffer that is read back, the next partial redraw blends onto swapped bytes. The trial's copy of `lv_conf.h` sets it to 0.
- **Graph tiles:** they need the value history, which the runtime builds in `esphelm_runtime.cpp` (`tile_series()`, not compiled here). The trial gives them an empty one. Clocks show as not set, and chart tiles say they have no map (no tile store).

## What a real editor integration would take
- **Editing on top:** the canvas shows the page, and the editor's HTML grid stays above it, transparent, for dragging, resizing, selection and slot taps. The tile drawer, path picker and everything else stay as they are.
- **One module per tile set and font set:**
  - the 480 and 720 fonts (or both in one module, about 300 KB more);
  - the CYD's fonts;
  - a mono module built from `esphelm_tiles_mono`.
  - Fonts generated from the YAML by ESPHome, as here, need an ESPHome compile per font set, in CI or committed.
- **Several pages side by side:** the harness drives one LVGL display. Either several LVGL displays in one module, or one page at a time with snapshots for the others.
- **Live values:** the editor already receives them and would pass them to `ep_set_value`. Graph tiles need `tile_series()` moved out of `esphelm_runtime.cpp` into a file the module can compile.
- **Build:**
  - Emscripten becomes a build dependency (CI, and anyone building the plugin), or the built module is committed like the generated units.
  - The SDL build provides the inputs (LVGL sources, `lv_conf.h`, fonts), so the module builds after an ESPHome compile.
- **What stays in TypeScript:** the schema, the editor's checks and the `fit`/size helpers the drawer uses. Some mirrored helpers (e.g. `windRose.ts`, `engine.ts`) could go once nothing in TypeScript draws.
- **Migration:** a tile at a time, the HTML preview as fallback until every tile is covered (no big-bang rewrite).

## Recommendation
**Go.** The phone draws a page faster than the throttled desktop.
- The display's code runs unchanged and draws exactly what the display shows.
- 289–349 KB compressed, and a page in well under 0.1 s even with the CPU slowed 4×.
- The cost is the build (Emscripten and the font sets) and the editing layer over the canvas, not the drawing.

A go means writing an ADR that reverses open question 7, and planning the integration above as its own phase.

## How to reproduce
The trial's scripts (`render.mjs`, a test page) were not kept. Since ADR-0048 the build lives in `firmware/preview/`:
```bash
source ~/emsdk/emsdk_env.sh
npm run generate:preview                     # the four modules, compiling SDL builds as needed
npx vitest run firmware/test/preview.wasm.test.ts   # renders goldens through them
```

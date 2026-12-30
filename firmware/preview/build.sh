#!/usr/bin/env bash
# The editor's preview modules (ADR-0048): the firmware's layout parser, renderer and tile set with
# LVGL, compiled to WebAssembly once per font set, into packages/editor/src/preview/modules/.
# The output is committed; CI rebuilds it and fails when it differs (npm run generate:preview).
#
# Each module takes LVGL, ArduinoJson, lv_conf.h and the fonts ESPHome rasterised from one SDL build:
#   color-480  firmware/esphelm_sdl.yaml        (the 480x480 boards)
#   color-720  firmware/esphelm_sdl_720.yaml    (the P4, 1280x800)
#   color-cyd  firmware/esphelm_sdl_cyd.yaml    (320x240 without PSRAM)
#   mono-400   firmware/esphelm_sdl_mono.yaml   (black and white, the mono tile set)
# An SDL build that hasn't been compiled is compiled first (ESPHOME, default ~/venv/bin/esphome).
#
# Needs Emscripten 4.0.10: source ~/emsdk/emsdk_env.sh (EMSDK set).
set -euo pipefail
# Globs and sort order files by the locale's collation; link order changes the bytes. One order
# everywhere, so a build here and one in CI give the same modules.
export LC_ALL=C

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
OUT="$HERE/build"
DEST="$ROOT/packages/editor/src/preview/modules"
JOBS="${JOBS:-$(nproc)}"
ESPHOME="${ESPHOME:-$HOME/venv/bin/esphome}"
EMSCRIPTEN_VERSION="4.0.10"
ESPHOME_VERSION="$("$ESPHOME" version | sed 's/^Version: //')"

command -v em++ >/dev/null || { echo "em++ not found: source ~/emsdk/emsdk_env.sh" >&2; exit 1; }
em++ --version | grep -q " $EMSCRIPTEN_VERSION " ||
  { echo "Emscripten $EMSCRIPTEN_VERSION needed (the committed modules are built with it)" >&2; exit 1; }
mkdir -p "$DEST"

# Paths never end up in the output, so a build here and one in CI give the same bytes.
PREFIX_MAP=(-ffile-prefix-map="$ROOT"=. -ffile-prefix-map="${EMSDK:-/nonexistent}"=/emsdk)

# A library of an SDL build: ESPHome before 2026.12 built host programs with PlatformIO
# (.piolibdeps/<node>/<lib>); since then natively, libraries in .esphome/pio_components/host/<hash>/,
# which the build's ninja file names.
host_lib() {
  local sdl="$1" node="$2" lib="$3"
  if [ -d "$sdl/.piolibdeps/$node/${lib#*/}" ]; then
    echo "$sdl/.piolibdeps/$node/${lib#*/}"
  elif [ -f "$sdl/.pioenvs/$node/build.ninja" ]; then
    grep -m1 -o "/[^ \"]*/pio_components/host/[0-9a-f]*/$lib/" "$sdl/.pioenvs/$node/build.ninja" | sed -n '1{s:/$::;p}'
  fi
}

build_module() {
  local name="$1" yaml="$2" node="$3" tiles="$4" extra="$5"
  local sdl="$ROOT/firmware/.esphome/build/$node"
  local out="$OUT/$name"
  # A build left by another ESPHome (a restored CI cache) has that version's fonts and lv_conf.h.
  local built
  built="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("esphome_version", ""))' \
    "$ROOT/firmware/.esphome/storage/$yaml.json" 2>/dev/null || true)"
  if [ ! -f "$sdl/src/main.cpp" ] || [ "$built" != "$ESPHOME_VERSION" ] ||
    [ -z "$(host_lib "$sdl" "$node" lvgl/lvgl)" ]; then
    echo "== compiling $yaml for its fonts and LVGL"
    (cd "$ROOT" && "$ESPHOME" compile "firmware/$yaml" >/dev/null)
  fi
  local lvgl json
  lvgl="$(host_lib "$sdl" "$node" lvgl/lvgl)"
  json="$(host_lib "$sdl" "$node" bblanchon/ArduinoJson)"
  [ -n "$lvgl" ] && [ -n "$json" ] || { echo "LVGL or ArduinoJson not found for $yaml" >&2; exit 1; }
  echo "== $name (from $yaml)"
  mkdir -p "$out/obj" "$out/inc/esphome/components"
  ln -sfn "$ROOT/firmware/components/esphelm_runtime" "$out/inc/esphome/components/esphelm_runtime"
  ln -sfn "$ROOT/firmware/components/$tiles" "$out/inc/esphome/components/$tiles"
  ln -sfn "$sdl/src/esphome/components/font" "$out/inc/esphome/components/font"
  # ESPHome 2026.12's font component decodes UTF-8 with its unicode component.
  local unicode=()
  if [ -d "$sdl/src/esphome/components/unicode" ]; then
    ln -sfn "$sdl/src/esphome/components/unicode" "$out/inc/esphome/components/unicode"
    unicode=("$sdl/src/esphome/components/unicode/unicode.cpp")
  fi
  ln -sfn "$HERE/shim/esphome/core" "$out/inc/esphome/core"

  # The SDL build's LVGL configuration, with the C library's malloc (ESPHome brings its own) and no
  # byte swap: LVGL swaps each flushed area in place for the panel (LV_COLOR_16_SWAP, from v8),
  # which the canvas doesn't want.
  sed -e 's/#define LV_USE_STDLIB_MALLOC LV_STDLIB_CUSTOM/#define LV_USE_STDLIB_MALLOC LV_STDLIB_CLIB/' \
    -e 's/#define LV_COLOR_16_SWAP 1/#define LV_COLOR_16_SWAP 0/' "$sdl/src/lv_conf.h" > "$out/lv_conf.h.new"
  cmp -s "$out/lv_conf.h.new" "$out/lv_conf.h" 2>/dev/null && rm "$out/lv_conf.h.new" || mv "$out/lv_conf.h.new" "$out/lv_conf.h"

  python3 -I "$HERE/extract_fonts.py" "$sdl/src/main.cpp" "$out/fonts.cpp"

  # LVGL's C sources, compiled once per configuration (only when missing or older).
  export out lvgl
  export LVOPT="-Os ${PREFIX_MAP[*]}"
  (cd "$lvgl" && find src -name '*.c' | sort) | xargs -P "$JOBS" -I{} bash -c '
    src="$lvgl/{}"; obj="$out/obj/$(echo {} | tr / _).o"
    if [ ! -f "$obj" ] || [ "$src" -nt "$obj" ] || [ "$out/lv_conf.h" -nt "$obj" ]; then
      emcc $LVOPT -DLV_CONF_H=1 "-DLV_CONF_PATH=\"$out/lv_conf.h\"" -DLV_KCONFIG_IGNORE -I"$lvgl" -c "$src" -o "$obj"
    fi'

  local cpp=(
    "$HERE/harness.cpp"
    "$out/fonts.cpp"
    "$sdl/src/esphome/components/font/font.cpp"
    "${unicode[@]}"
    "$ROOT/firmware/components/esphelm_runtime/layout_parser.cpp"
    "$ROOT/firmware/components/esphelm_runtime/renderer.cpp"
    "$ROOT/firmware/components/esphelm_runtime/widget_base.cpp"
    "$ROOT/firmware/components/esphelm_runtime/value_history.cpp"
    "$ROOT/firmware/components/esphelm_runtime/alarms.cpp"
    "$ROOT/firmware/components/esphelm_runtime/race_timer.cpp"
    "$ROOT/firmware/components/esphelm_runtime/chart_store.cpp"
    "$ROOT/firmware/components/$tiles"/*.cpp
  )
  # shellcheck disable=SC2086 # $extra holds zero or more flags
  em++ -Os -std=gnu++20 -fno-exceptions "${PREFIX_MAP[@]}" \
    -DLV_CONF_H=1 "-DLV_CONF_PATH=\"$out/lv_conf.h\"" -DLV_KCONFIG_IGNORE -I"$lvgl" \
    -I"$out/inc" -I"$json/src" -I"$ROOT/firmware/components/esphelm_runtime" \
    -DUSE_LVGL_FONT -DUSE_ESPHELM_CHARTS -DUSE_ESPHELM_EXTRA_TILES $extra -Wno-c++11-narrowing \
    "${cpp[@]}" "$out"/obj/*.o -o "$DEST/$name.js" \
    -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=EsphelmPreview -sENVIRONMENT=web,node \
    -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=16MB \
    -sEXPORTED_FUNCTIONS=_ep_init,_ep_info,_ep_set_layout,_ep_error,_ep_set_value,_ep_set_forecast,_ep_set_tide,_ep_set_meta,_ep_frame,_ep_page_rect,_ep_set_footer,_ep_set_sound,_ep_set_utc,_malloc,_free \
    -sEXPORTED_RUNTIME_METHODS=UTF8ToString,stringToNewUTF8,HEAPU8,HEAP32
}

build_module color-480 esphelm_sdl.yaml esphelm-sdl esphelm_tiles_color ""
build_module color-720 esphelm_sdl_720.yaml esphelm-sdl-720 esphelm_tiles_color ""
build_module color-cyd esphelm_sdl_cyd.yaml esphelm-sdl-cyd esphelm_tiles_color ""
build_module mono-400 esphelm_sdl_mono.yaml esphelm-sdl-mono esphelm_tiles_mono "-DESPHELM_PREVIEW_MONO"

node "$HERE/manifest.mjs" "$DEST"
ls -l "$DEST"

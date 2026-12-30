"""esphelm_tiles_color: the colour tile set for esphelm_runtime (ADR-0035).

A firmware is built with exactly one tile set: `esphelm_tiles_color:` in its YAML next to
`esphelm_runtime:`. It defines the tile set functions declared in esphelm_runtime/widgets.h
(colors_for, make_tile_widget, tile_types); no other tile set's code is compiled in.
"""

import esphome.codegen as cg
import esphome.config_validation as cv

CODEOWNERS = ["@batuakan"]
DEPENDENCIES = ["esphelm_runtime"]

# LVGL features the colour tiles need on top of the core's (esphelm_runtime LVGL_FEATURES).
# "image": lv_scale links against it for image needles.
LVGL_FEATURES = ("scale", "line", "bar", "switch", "button", "image", "chart", "arc", "canvas")

CONF_EXTRA_TILES = "extra_tiles"

# extra_tiles: false leaves the specialist tiles out (weather, forecast, tide, performance, tack,
# hvac, race_timer; ADR-0064), for a board whose flash is full (the C3). The display then doesn't
# list them in its hello, so the plugin refuses layouts with one and the editor doesn't offer them.
CONFIG_SCHEMA = cv.Schema({cv.Optional(CONF_EXTRA_TILES, default=True): cv.boolean})


def _enable_lvgl_features(config):
    try:
        from esphome.components.lvgl.defines import add_define, add_lv_use
    except ImportError:  # pragma: no cover - fallback for a changed ESPHome internal API
        return config
    add_lv_use(*LVGL_FEATURES)
    # A pinch scales the chart's RGB565 map tiles (ADR-0059) and a turned chart rotates its map
    # (ADR-0060): LVGL's software renderer transforms them into an RGB565A8 buffer (colour and
    # coverage) and blends that, which ESPHome only enables for images that use it.
    add_define("LV_DRAW_SW_SUPPORT_RGB565A8", "1")
    return config


FINAL_VALIDATE_SCHEMA = _enable_lvgl_features


async def to_code(config):
    try:
        from esphome.components.lvgl.defines import add_lv_use  # noqa: F401
    except ImportError:  # pragma: no cover
        for feature in LVGL_FEATURES:
            cg.add_build_flag(f"-DLV_USE_{feature.upper()}=1")
    # Chart tiles (ADR-0030): the core's map tile store and its worker are compiled in.
    cg.add_define("USE_ESPHELM_CHARTS")
    if config[CONF_EXTRA_TILES]:
        cg.add_define("USE_ESPHELM_EXTRA_TILES")

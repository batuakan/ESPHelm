// The editor's preview module (ADR-0048): the display's own layout parser, renderer and tile set,
// drawn into a memory framebuffer that the editor copies to a canvas. No ESPHome, no network: the
// editor gives the layout, the values and the server's zones.
//
// Built by build.sh once per font set; ESPHELM_PREVIEW_MONO for the black-and-white tile set.
// API (C, exported):
//   ep_init(w, h)                      set up, or change the screen size
//   ep_info()                          JSON: kind, fontLineHeights, digitFontLineHeights (as in hello)
//   ep_set_layout(json, len, page, theme)  0 shown; >0 parser errors (first in ep_error()); -1 not built
//   ep_error()                         the first parser error of the last refused layout
//   ep_set_value(path, json)           a SignalK value, as a delta brings it
//   ep_set_meta(path, json)            a path's meta.zones (JSON array, or null for none; ADR-0020)
//   ep_frame(ms)                       move the clock on, draw; returns the screen as RGBA
//   ep_page_rect()                     the page area (x, y, w, h), where the tile grid is
//   ep_set_footer(on)                  show the footer (displays with touch) or not, as hello says
//   ep_set_utc(seconds)                fix the clock (tests); 0: the browser's clock

#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <map>
#include <memory>
#include <set>
#include <string>
#include <vector>

#include <emscripten/emscripten.h>

#include <ArduinoJson.h>

#include "lvgl.h"
#include "esphome/components/esphelm_runtime/alarms.h"
#include "esphome/components/esphelm_runtime/esphelm_apply_zones.h"
#include "esphome/components/esphelm_runtime/esphelm_history_series.h"
#include "esphome/components/esphelm_runtime/esphelm_mono.h"
#include "esphome/components/esphelm_runtime/esphelm_server_zones.h"
#include "esphome/components/esphelm_runtime/forecast_parse.h"
#include "esphome/components/esphelm_runtime/tide_parse.h"
#include "esphome/components/esphelm_runtime/layout_parser.h"
#include "esphome/components/esphelm_runtime/renderer.h"
#include "esphome/components/esphelm_runtime/value_history.h"
#include "esphome/components/esphelm_runtime/widgets.h"

namespace esphome {

void preview_fonts(esphelm_runtime::Fonts &f);  // fonts.cpp, from extract_fonts.py

static uint32_t g_now = 1;  // the preview's clock, moved on by ep_frame()
static double g_utc = 0;    // a fixed Unix time (ep_set_utc), else the browser's clock
uint32_t millis() { return g_now; }

namespace {

using esphelm_runtime::Widget;

// The display's alarm table (ADR-0038), as alarms tiles read it. The editor shows a display
// that is online with the plugin reachable, so ACK buttons look as they do then; the banner
// itself isn't drawn (AlarmBanner::tick is never called).
struct PreviewAlarms : esphelm_runtime::AlarmBanner {
  PreviewAlarms() {
    this->online_ = true;
    this->can_ack_ = true;
  }
};

struct Preview {
  int width{0}, height{0};
  lv_display_t *display{nullptr};
  std::vector<uint16_t> fb;   // RGB565, what LVGL draws into (direct mode, whole screen)
  std::vector<uint8_t> rgba;  // what the canvas takes
  lv_obj_t *container{nullptr};
  esphelm_runtime::Renderer renderer;
  esphelm_runtime::Fonts fonts;
  PreviewAlarms alarms;
  esphelm::forecast::Store forecast;  // the plugin's forecast answer (ADR-0055), ep_set_forecast
  esphelm::tide::Store tide;          // the plugin's tide answer (ADR-0057), ep_set_tide
  esphelm::RaceTimer race;            // signalk-racer's countdown, from its values (ADR-0063)
  esphelm::ValueHistory history;
  esphelm::Layout layout;
  bool has_layout{false};
  bool sound{false};               // the display has a speaker (hello capabilities.sound)
  std::set<std::string> recorded;  // the history keys the display records for this layout
  size_t page{0};
  std::vector<std::unique_ptr<Widget>> widgets;
  std::map<std::string, ArduinoJson::JsonDocument> values;
  std::map<std::string, std::vector<esphelm::ServerZone>> server_zones;
  std::string error;
  std::string info;
  int32_t rect[4]{0, 0, 0, 0};
  uint32_t last_resend{0};
};

Preview *g = nullptr;

uint32_t tick_cb() { return g_now; }

void flush_cb(lv_display_t *disp, const lv_area_t *, uint8_t *) { lv_display_flush_ready(disp); }

void set_size(int w, int h) {
  g->width = w;
  g->height = h;
  g->fb.assign(static_cast<size_t>(w) * h, 0);
  g->rgba.assign(static_cast<size_t>(w) * h * 4, 255);
  lv_display_set_resolution(g->display, w, h);
  lv_display_set_buffers(g->display, g->fb.data(), nullptr, static_cast<uint32_t>(g->fb.size() * 2),
                         LV_DISPLAY_RENDER_MODE_DIRECT);
  lv_obj_set_size(g->container, w, h);
}

// Values go stale after their timeout, as on the display. The editor sends a value when it
// changes; the module hands every value to its widgets again now and then, as a fresh update,
// so a value that doesn't change doesn't look stale.
void send_values(uint32_t now) {
  std::vector<std::string> paths;
  for (auto &w : g->widgets) {
    paths.clear();
    w->paths(paths);
    for (const auto &p : paths) {
      auto it = g->values.find(p);
      if (it != g->values.end())
        w->on_value(p, it->second.as<ArduinoJson::JsonVariantConst>(), now);
    }
  }
}

bool build_page() {
  esphelm_runtime::WidgetEnv env;
  env.fonts = g->fonts;
  env.colors = esphelm_runtime::colors_for(g->layout.theme);
  env.default_stale_ms = 15000;  // the runtime's default stale_after
  env.put = [](const std::string &, const esphelm_runtime::PutValue &) {};
  env.can_put = []() { return true; };
  env.psram = true;
  env.night = esphelm::red_only(g->layout.theme);
  env.dark = esphelm::dark_page(g->layout.theme);
  // The display marks the values it records (ADR-0018); the preview has no values recorded, but
  // marks the same tiles.
  env.has_history = [](const std::string &key) { return g->recorded.count(key) > 0; };
  env.history = &g->history;
  env.utc_now = [](int64_t &utc) {
    utc = g_utc > 0 ? static_cast<int64_t>(g_utc) : static_cast<int64_t>(std::time(nullptr));
    return true;
  };
  env.time_zone = g->layout.settings.time_zone;
  env.open_history = [](const std::string &) {};
  env.alarms = &g->alarms;
  env.forecast = &g->forecast;
  env.tide = &g->tide;
  env.race = &g->race;
  env.ack_alarm = [](const std::string &) { return false; };
  // The footer's crossed-out speaker (ADR-0047), as EsphelmRuntime::apply_sound_() sets it.
  g->renderer.set_muted(g->sound && g->layout.settings.sound_mute);
  g->widgets.clear();
  if (!g->renderer.show_page(g->layout, g->page, env, g->widgets))
    return false;
  lv_obj_t *area = lv_obj_get_child(g->container, 0);
  if (area != nullptr) {
    lv_area_t a;
    lv_obj_get_coords(area, &a);
    g->rect[0] = a.x1;
    g->rect[1] = a.y1;
    g->rect[2] = lv_area_get_width(&a);
    g->rect[3] = lv_area_get_height(&a);
  }
  send_values(g_now);
  return true;
}

}  // namespace
}  // namespace esphome

using namespace esphome;

extern "C" {

EMSCRIPTEN_KEEPALIVE int ep_init(int w, int h) {
  if (w <= 0 || h <= 0 || w > 4096 || h > 4096)
    return 1;
  if (g != nullptr) {
    if (w != g->width || h != g->height) {
      set_size(w, h);
      if (g->has_layout)
        build_page();
    }
    return 0;
  }
  g = new Preview();
  lv_init();
  lv_tick_set_cb(tick_cb);
  g->display = lv_display_create(w, h);
  lv_display_set_color_format(g->display, LV_COLOR_FORMAT_RGB565);
  lv_display_set_flush_cb(g->display, flush_cb);
  g->container = lv_obj_create(lv_screen_active());
  lv_obj_remove_style_all(g->container);
  set_size(w, h);
  preview_fonts(g->fonts);
  g->renderer.set_container(g->container);
  g->renderer.set_fonts(g->fonts);
  g->alarms.set_fonts(g->fonts);
  g->alarms.set_capacity(16);  // as a display with PSRAM (env.psram)
  // What the display says in hello (EsphelmRuntime::send_hello_), so the editor can match it.
  ArduinoJson::JsonDocument doc;
  doc["kind"] = esphelm_runtime::display_kind();
  ArduinoJson::JsonArray lines = doc["fontLineHeights"].to<ArduinoJson::JsonArray>();
  ArduinoJson::JsonArray digits = doc["digitFontLineHeights"].to<ArduinoJson::JsonArray>();
  for (uint8_t i = 0; i < g->fonts.count; i++)
    (g->fonts.digits[i] ? digits : lines).add(lv_font_get_line_height(g->fonts.ladder[i]));
  ArduinoJson::serializeJson(doc, g->info);
  return 0;
}

EMSCRIPTEN_KEEPALIVE const char *ep_info() { return g->info.c_str(); }

/// `theme`: -1 the layout's, else 0 day, 1 night, 2 dark.
EMSCRIPTEN_KEEPALIVE int ep_set_layout(const char *json, int len, int page, int theme) {
  g->widgets.clear();
  esphelm::ParseResult r = esphelm::parse_layout(json, static_cast<size_t>(len));
  if (!r.ok) {
    g->error = r.errors.empty() ? std::string("refused")
                                : std::string(r.errors.front().code) + " at " + r.errors.front().pointer;
    g->has_layout = false;
    return r.errors.empty() ? 1 : static_cast<int>(r.errors.size());
  }
  g->error.clear();
  g->layout = std::move(r.layout);
  if (theme >= 0 && theme <= 2)
    g->layout.theme = static_cast<esphelm::Theme>(theme);
  g->page = page >= 0 && static_cast<size_t>(page) < g->layout.pages.size() ? static_cast<size_t>(page) : 0;
  for (auto &p : g->layout.pages)
    for (auto &t : p.tiles) {
      t.own_zones = t.zones;
    }
  esphelm::apply_server_zones(g->layout, g->server_zones, g->page);
  std::vector<esphelm_runtime::HistorySeries> series;
  for (const auto &p : g->layout.pages)
    for (const auto &t : p.tiles)
      esphelm_runtime::tile_series(t, series);
  g->recorded.clear();
  for (const auto &s : series)
    g->recorded.insert(s.key);
  g->has_layout = true;
  return build_page() ? 0 : -1;
}

EMSCRIPTEN_KEEPALIVE const char *ep_error() { return g->error.c_str(); }

EMSCRIPTEN_KEEPALIVE int ep_set_value(const char *path, const char *json) {
  ArduinoJson::JsonDocument doc;
  if (ArduinoJson::deserializeJson(doc, json))
    return 1;
  // The display hands every notification to its alarm table (EsphelmRuntime's
  // "notifications.*" listener); alarms tiles list them from there.
  if (std::strncmp(path, "notifications.", 14) == 0)
    g->alarms.on_value(path, doc.as<ArduinoJson::JsonVariantConst>());
  // And signalk-racer's countdown to its race timer (EsphelmRuntime::watch_race_).
  const ArduinoJson::JsonVariantConst v = doc.as<ArduinoJson::JsonVariantConst>();
  if (std::strcmp(path, esphelm::race::PATH_TIME_TO_START) == 0) {
    const bool has = !v.is<bool>() && v.is<double>();
    g->race.on_time_to_start(has, has ? v.as<double>() : 0, g_now);
  } else if (std::strcmp(path, esphelm::race::PATH_START_TIME) == 0) {
    int64_t utc = 0;
    const bool started = v.is<const char *>();
    const bool parsed = started && esphelm::wallclock::parse_iso_utc(v.as<const char *>(), utc);
    g->race.on_start_time(started, parsed, utc, g_now);
  }
  g->values[path] = std::move(doc);
  esphome::send_values(g_now);
  return 0;
}

/// The forecast tiles' answer (ADR-0055), as the display reads it from the plugin; 1 if refused.
EMSCRIPTEN_KEEPALIVE int ep_set_forecast(const char *json, int len) {
  esphelm::forecast::Data data;
  const char *why = "";
  if (!esphelm::forecast::parse(json, static_cast<size_t>(len), data, why)) {
    g->error = why;
    return 1;
  }
  g->forecast.set(data);
  return 0;
}

/// The tide tiles' answer (ADR-0057), as the display reads it from the plugin; 1 if refused.
EMSCRIPTEN_KEEPALIVE int ep_set_tide(const char *json, int len) {
  auto data = std::make_unique<esphelm::tide::Data>();
  const char *why = "";
  if (!esphelm::tide::parse(json, static_cast<size_t>(len), *data, why)) {
    g->error = why;
    return 1;
  }
  g->tide.set(*data);
  return 0;
}

EMSCRIPTEN_KEEPALIVE int ep_set_meta(const char *path, const char *zones_json) {
  ArduinoJson::JsonDocument doc;
  if (ArduinoJson::deserializeJson(doc, zones_json))
    return 1;
  std::vector<esphelm::ServerZone> zones;
  esphelm::parse_server_zones(doc.as<ArduinoJson::JsonVariantConst>(), zones);
  if (zones.empty())
    g->server_zones.erase(path);
  else
    g->server_zones[path] = std::move(zones);
  if (g->has_layout && esphelm::apply_server_zones(g->layout, g->server_zones, g->page))
    return esphome::build_page() ? 0 : -1;
  return 0;
}

EMSCRIPTEN_KEEPALIVE uint8_t *ep_frame(int ms) {
  g_now += static_cast<uint32_t>(ms > 0 ? ms : 0);
  if (g_now - g->last_resend > 5000) {
    g->last_resend = g_now;
    esphome::send_values(g_now);
  }
  for (auto &w : g->widgets)
    w->tick(g_now);
  lv_timer_handler();
  lv_refr_now(g->display);
  const size_t n = g->fb.size();
  for (size_t i = 0; i < n; i++) {
#ifdef ESPHELM_PREVIEW_MONO
    // As the mono firmware turns each flushed pixel black or white (esphelm_mono.h); on a copy,
    // so the next partial redraw still draws over the real colours.
    const uint16_t p = esphelm::mono::threshold_rgb565(g->fb[i]);
#else
    const uint16_t p = g->fb[i];
#endif
    const uint8_t r = (p >> 11) & 0x1F, gg = (p >> 5) & 0x3F, b = p & 0x1F;
    g->rgba[i * 4 + 0] = static_cast<uint8_t>((r << 3) | (r >> 2));
    g->rgba[i * 4 + 1] = static_cast<uint8_t>((gg << 2) | (gg >> 4));
    g->rgba[i * 4 + 2] = static_cast<uint8_t>((b << 3) | (b >> 2));
  }
  return g->rgba.data();
}

EMSCRIPTEN_KEEPALIVE const int32_t *ep_page_rect() { return g->rect; }

EMSCRIPTEN_KEEPALIVE int ep_set_footer(int on) {
  if (g->renderer.footer_visible() == (on != 0))
    return 0;
  g->renderer.set_footer_visible(on != 0);
  return g->has_layout && !esphome::build_page() ? -1 : 0;
}

EMSCRIPTEN_KEEPALIVE int ep_set_sound(int on) {
  if (g->sound == (on != 0))
    return 0;
  g->sound = on != 0;
  return g->has_layout && !esphome::build_page() ? -1 : 0;
}

EMSCRIPTEN_KEEPALIVE void ep_set_utc(double seconds) { g_utc = seconds; }

}  // extern "C"

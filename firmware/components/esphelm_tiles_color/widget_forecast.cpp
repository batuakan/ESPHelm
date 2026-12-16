// The forecast tile (ADR-0055). Shared helpers: widget_common.h; text and layout:
// esphelm_forecast.h; icons: esphelm_weather_shapes.h, filled by esphelm_icon_raster.h.
#include "widget_common.h"

#include <algorithm>
#include <cmath>
#include <cstdio>

#include "esphome/components/esphelm_runtime/esphelm_forecast.h"
#include "esphome/components/esphelm_runtime/esphelm_icon_raster.h"
#include "esphome/components/esphelm_runtime/esphelm_sizes.h"
#include "esphome/components/esphelm_runtime/esphelm_weather.h"
#include "esphome/core/hal.h"
#include "src/misc/cache/instance/lv_image_cache.h"

namespace esphome {
namespace esphelm_runtime {

namespace ef = esphelm::forecast;
namespace ws = esphelm::weather_shapes;

namespace {
constexpr uint32_t CHECK_INTERVAL_MS = 1000;  // a new answer, a new day, getting old
constexpr int32_t GAP = 6;
constexpr int32_t ARROW_GAP = 3;  // between the wind arrow and its text
}  // namespace

/**
 * The next days from the plugin's forecast (ADR-0055): per day its weekday ("Today" while the
 * display knows the date), an icon, the high and low, and the wind or the rain. Days sit in
 * columns, or in rows when the tile is taller than wide; those that don't fit are dropped from the
 * end (esphelm::forecast::fit(), forecastFit() in the editor). Days before today (an answer kept
 * from yesterday) are skipped. An answer older than FORECAST_STALE_HOURS is drawn muted; without
 * one the tile says "No forecast". Follows no paths: it reads the runtime's forecast and redraws
 * when that changes. Memory: 5 LVGL objects per day (at most 7) and an A8 mask per icon shown
 * (side^2 bytes each), filled when the icon or its size first appears.
 */
class ForecastWidget : public Widget {
 public:
  ForecastWidget(lv_obj_t *cell, const esphelm::Tile &tile, const WidgetEnv &env)
      : id_(tile.id), cfg_(tile.forecast), colors_(env.colors), fonts_(env.fonts), cell_(cell),
        store_(env.forecast), utc_now_(env.utc_now), tz_(env.time_zone) {
    temperature_unit_ = esphelm::units::find_unit(cfg_.fahrenheit ? "degF" : "degC");
    wind_unit_ = esphelm::units::find_unit(esphelm::FORECAST_WIND_UNITS[cfg_.wind_unit]);
    lv_obj_remove_flag(cell, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_remove_flag(cell, LV_OBJ_FLAG_CLICKABLE);
    caption_ = make_label(cell, env.fonts.small, colors_.muted, tile.data.label);
    lv_label_set_long_mode(caption_, LV_LABEL_LONG_MODE_DOTS);
    empty_ = make_label(cell, env.fonts.small, colors_.muted, "No forecast");
    for (int i = 0; i < cfg_.days; i++) {
      Slot &s = slots_[i];
      s.owner = this;
      s.day = make_label(cell, env.fonts.small, colors_.text, "");
      s.icon = lv_obj_create(cell);
      lv_obj_remove_style_all(s.icon);
      lv_obj_remove_flag(s.icon, LV_OBJ_FLAG_CLICKABLE);
      lv_obj_add_event_cb(
          s.icon,
          [](lv_event_t *e) {
            Slot *slot = static_cast<Slot *>(lv_event_get_user_data(e));
            slot->owner->draw_icon_(e, *slot);
          },
          LV_EVENT_DRAW_MAIN, &s);
      s.temps = make_label(cell, env.fonts.small, colors_.text, "");
      s.third = make_label(cell, env.fonts.small, colors_.muted, "");
      s.arrow = lv_obj_create(cell);
      lv_obj_remove_style_all(s.arrow);
      lv_obj_remove_flag(s.arrow, LV_OBJ_FLAG_CLICKABLE);
      lv_obj_add_flag(s.arrow, LV_OBJ_FLAG_HIDDEN);
      lv_obj_add_event_cb(
          s.arrow,
          [](lv_event_t *e) {
            Slot *slot = static_cast<Slot *>(lv_event_get_user_data(e));
            slot->owner->draw_arrow_(e, *slot);
          },
          LV_EVENT_DRAW_MAIN, &s);
      for (lv_obj_t *l : {s.day, s.temps, s.third})
        lv_label_set_long_mode(l, LV_LABEL_LONG_MODE_DOTS);
    }
  }
  ~ForecastWidget() override { drop_masks_(); }

  const std::string &id() const override { return id_; }
  void paths(std::vector<std::string> &out) const override {}  // the runtime keeps the forecast
  void on_value(const std::string &path, ArduinoJson::JsonVariantConst value, uint32_t now) override {}

  void layout_done() override {
    const int32_t w = lv_obj_get_content_width(cell_);
    const int32_t h = lv_obj_get_content_height(cell_);
    const int32_t line = line_height(fonts_.small) + 2;
    const bool caption = lv_label_get_text(caption_)[0] != '\0';
    const int32_t header = caption ? line : 0;
    fit_ = ef::fit(w, h, line, header, cfg_.days, cfg_.show != esphelm::ForecastConfig::Show::NONE);
    // A row gives the weekday and the temperatures their width first; the icon gets what is left
    // between them (none below the smallest icon).
    const int32_t day_w = text_width("Today", fonts_.small) + GAP;
    const int32_t temps_w = text_width("88°/8°", fonts_.small) + GAP;
    if (fit_.vertical && fit_.icon > 0) {
      const int32_t room = w - day_w - temps_w - (fit_.third ? text_width("88 kn", fonts_.small) + arrow_side_() + ARROW_GAP : 0) - GAP;
      fit_.icon = std::min<int32_t>(fit_.icon, room);
      if (fit_.icon < esphelm::sizes::FORECAST_MIN_ICON)
        fit_.icon = 0;
    }
    if (fit_.icon != mask_side_)
      drop_masks_();
    mask_side_ = fit_.icon;

    if (caption) {
      lv_obj_set_size(caption_, w, line_height(fonts_.small));
      lv_obj_align(caption_, LV_ALIGN_TOP_LEFT, 0, 0);
    } else {
      lv_obj_add_flag(caption_, LV_OBJ_FLAG_HIDDEN);
    }
    lv_obj_align(empty_, LV_ALIGN_CENTER, 0, header / 2);

    const int32_t text_h = line_height(fonts_.small);
    const int32_t avail = std::max<int32_t>(0, h - header);
    // Columns too narrow for the arrow and "88-88 kn" on one line put the arrow on its own line
    // above the text when the tile has a line to spare, so the gust stays.
    wind_lines_ = 1;
    if (!fit_.vertical && fit_.third && cfg_.show == esphelm::ForecastConfig::Show::WIND) {
      const int32_t column = w / fit_.count - 2;
      const int32_t one_line = text_width("88-88 kn", fonts_.small) + arrow_side_() + ARROW_GAP;
      if (one_line > column && avail - (4 * line + fit_.icon) >= 0)
        wind_lines_ = 2;
    }
    for (int i = 0; i < cfg_.days; i++) {
      Slot &s = slots_[i];
      if (fit_.vertical) {
        // A row: weekday, icon, temperatures, and the third line on the right.
        const int32_t row = avail / fit_.count;
        const int32_t y = header + i * row;
        const int32_t mid = y + row / 2;
        lv_obj_set_size(s.day, day_w, text_h);
        lv_obj_set_pos(s.day, 0, mid - text_h / 2);
        lv_obj_set_style_text_align(s.day, LV_TEXT_ALIGN_LEFT, LV_PART_MAIN);
        lv_obj_set_size(s.icon, std::max<int32_t>(1, fit_.icon), std::max<int32_t>(1, fit_.icon));
        lv_obj_set_pos(s.icon, day_w, mid - fit_.icon / 2);
        const int32_t text_x = day_w + (fit_.icon > 0 ? fit_.icon + GAP : 0);
        const int32_t rest = std::max<int32_t>(10, w - text_x);
        // Without a third line the temperatures sit on the right; with one, after the icon.
        const int32_t temps = fit_.third ? std::min(temps_w, rest) : rest;
        lv_obj_set_size(s.temps, temps, text_h);
        lv_obj_set_pos(s.temps, text_x, mid - text_h / 2);
        lv_obj_set_style_text_align(s.temps, fit_.third ? LV_TEXT_ALIGN_LEFT : LV_TEXT_ALIGN_RIGHT, LV_PART_MAIN);
        third_w_ = std::max<int32_t>(10, rest - temps);
        lv_obj_set_size(s.third, third_w_, text_h);
        lv_obj_set_pos(s.third, text_x + temps, mid - text_h / 2);
        s.third_x = text_x + temps;
        s.third_y = mid - text_h / 2;
        s.arrow_y = s.third_y;
        lv_obj_set_style_text_align(s.third, LV_TEXT_ALIGN_RIGHT, LV_PART_MAIN);
      } else {
        // A column: weekday, icon, temperatures, third line, centred in the band under the caption.
        const int32_t column = w / fit_.count;
        const int32_t x = i * column;
        const int lines = 2 + (fit_.third ? wind_lines_ : 0);
        const int32_t used = lines * line + fit_.icon;
        int32_t y = header + std::max<int32_t>(0, (avail - used) / 2);
        third_w_ = column - 2;
        for (lv_obj_t *l : {s.day, s.temps, s.third}) {
          lv_obj_set_size(l, column - 2, text_h);
          lv_obj_set_style_text_align(l, LV_TEXT_ALIGN_CENTER, LV_PART_MAIN);
        }
        lv_obj_set_pos(s.day, x + 1, y);
        y += line;
        lv_obj_set_size(s.icon, std::max<int32_t>(1, fit_.icon), std::max<int32_t>(1, fit_.icon));
        lv_obj_set_pos(s.icon, x + (column - fit_.icon) / 2, y);
        y += fit_.icon;
        lv_obj_set_pos(s.temps, x + 1, y);
        y += line;
        s.arrow_y = y;
        if (wind_lines_ == 2)
          y += line;
        lv_obj_set_pos(s.third, x + 1, y);
        s.third_x = x + 1;
        s.third_y = y;
      }
      lv_obj_set_size(s.arrow, arrow_side_(), arrow_side_());
    }
    drawn_version_ = UINT32_MAX;  // redraw
    last_check_ms_ = 0;
  }

  void tick(uint32_t now) override {
    if (last_check_ms_ != 0 && now - last_check_ms_ < CHECK_INTERVAL_MS)
      return;
    last_check_ms_ = now;
    int64_t utc = 0;
    const bool known = utc_now_ && utc_now_(utc);
    const int64_t today = known ? esphelm::wallclock::floor_div(utc + esphelm::wallclock::offset(tz_, utc), 86400) : 0;
    const ef::Data *data = store_ != nullptr ? &store_->data : nullptr;
    const bool stale = known && data != nullptr && data->updated != 0 &&
                       utc - data->updated > static_cast<int64_t>(esphelm::sizes::FORECAST_STALE_HOURS) * 3600;
    const uint32_t version = store_ != nullptr ? store_->version : 0;
    if (version == drawn_version_ && known == drawn_known_ && today == drawn_today_ && stale == drawn_stale_)
      return;
    drawn_version_ = version;
    drawn_known_ = known;
    drawn_today_ = today;
    drawn_stale_ = stale;
    redraw_(data, known, today, stale);
  }

 protected:
  struct Slot {
    ForecastWidget *owner{nullptr};
    lv_obj_t *day{nullptr}, *icon{nullptr}, *temps{nullptr}, *third{nullptr};
    lv_obj_t *arrow{nullptr};
    int8_t icon_value{ws::NONE};
    double arrow_degrees{NAN};    // where the wind arrow points (esphelm::forecast::arrow_degrees)
    int32_t third_x{0}, third_y{0};  // the third line's box (third_w_ wide)
    int32_t arrow_y{0};              // the arrow's line: the third's, or the one above it
    std::string day_shown, temps_shown, third_shown;
  };

  /** The wind arrow's side: a little under the text's height. */
  int32_t arrow_side_() const { return std::max<int32_t>(8, line_height(fonts_.small) * 3 / 4); }

  std::string number_(float si, const esphelm::units::UnitDef *unit) const {
    if (std::isnan(si) || unit == nullptr)
      return "";
    char buf[16];
    std::snprintf(buf, sizeof(buf), "%.0f", esphelm::units::to_display(si, *unit));
    return buf;
  }

  /** The wind of a day: 0 "12-18 kn", 1 "12-18", 2 "12". */
  std::string wind_text_(const ef::Day &d, int form, const char *unit) const {
    const std::string speed = number_(d.wind, wind_unit_);
    if (form >= 2)
      return speed;
    return ef::wind(speed, number_(d.gust, wind_unit_), form == 0 ? unit : "");
  }

  /** The wind's width: its arrow (when the direction is known and on the line) and its text. */
  int32_t wind_width_(const ef::Day &d, const std::string &text) const {
    const bool arrow = wind_lines_ == 1 && !std::isnan(d.dir);
    return text_width(text.c_str(), fonts_.small) + (arrow ? arrow_side_() + ARROW_GAP : 0);
  }

  void redraw_(const ef::Data *data, bool known, int64_t today, bool stale) {
    // The days from today on (all of them while the date isn't known).
    const ef::Day *shown[esphelm::sizes::FORECAST_MAX_DAYS];
    int n = 0;
    if (data != nullptr) {
      for (int i = 0; i < data->count && n < fit_.count; i++) {
        int64_t d;
        if (known && ef::date_days(data->days[i].date, d) && d < today)
          continue;
        shown[n++] = &data->days[i];
      }
    }
    if (n == 0)
      lv_obj_remove_flag(empty_, LV_OBJ_FLAG_HIDDEN);
    else
      lv_obj_add_flag(empty_, LV_OBJ_FLAG_HIDDEN);
    const lv_color_t text = stale ? colors_.muted : colors_.text;
    const char *t_unit = temperature_unit_ != nullptr ? temperature_unit_->label : "";
    const char *w_unit = wind_unit_ != nullptr ? wind_unit_->label : "";
    // Narrow days drop the wind's unit, then the gust: one form for every day shown.
    const bool wind = cfg_.show == esphelm::ForecastConfig::Show::WIND;
    int wind_form = 0;
    if (wind) {
      for (int i = 0; i < n && wind_form < 2; i++) {
        while (wind_form < 2 && wind_width_(*shown[i], wind_text_(*shown[i], wind_form, w_unit)) > third_w_)
          wind_form++;
      }
    }
    for (int i = 0; i < cfg_.days; i++) {
      Slot &s = slots_[i];
      const bool on = i < n;
      lv_obj_add_flag(s.arrow, LV_OBJ_FLAG_HIDDEN);
      for (lv_obj_t *o : {s.day, s.icon, s.temps, s.third}) {
        if (on)
          lv_obj_remove_flag(o, LV_OBJ_FLAG_HIDDEN);
        else
          lv_obj_add_flag(o, LV_OBJ_FLAG_HIDDEN);
      }
      if (!fit_.third || !on)
        lv_obj_add_flag(s.third, LV_OBJ_FLAG_HIDDEN);
      if (fit_.icon == 0)
        lv_obj_add_flag(s.icon, LV_OBJ_FLAG_HIDDEN);
      if (!on)
        continue;
      const ef::Day &d = *shown[i];
      set_text(s.day, s.day_shown, ef::weekday_text(d.date, today, known));
      set_text(s.temps, s.temps_shown,
               ef::temps(number_(d.high, temperature_unit_), number_(d.low, temperature_unit_), t_unit));
      std::string third;
      if (cfg_.show == esphelm::ForecastConfig::Show::WIND)
        third = wind_text_(*shown[i], wind_form, w_unit);
      else if (cfg_.show == esphelm::ForecastConfig::Show::RAIN)
        third = ef::rain(d.rain);
      set_text(s.third, s.third_shown, third);
      if (wind && fit_.third)
        place_wind_(s, d, third);
      lv_obj_set_style_text_color(s.day, text, LV_PART_MAIN);
      lv_obj_set_style_text_color(s.temps, text, LV_PART_MAIN);
      s.icon_value = d.icon;
      if (s.icon_value != ws::NONE)
        fill_mask_(s.icon_value);
      lv_obj_invalidate(s.icon);
    }
    stale_ = stale;
  }

  /**
   * The arrow before the wind's text, the two centred in a column or on the right of a row. The
   * arrow points the way the wind blows; none when the direction is unknown.
   */
  void place_wind_(Slot &s, const ef::Day &d, const std::string &text) {
    s.arrow_degrees = ef::arrow_degrees(d.dir);
    const bool arrow = !std::isnan(s.arrow_degrees) && !text.empty();
    const int32_t side = arrow_side_();
    const int32_t text_h = line_height(fonts_.small);
    const int32_t tw = std::min<int32_t>(third_w_, text_width(text.c_str(), fonts_.small) + 2);
    if (wind_lines_ == 2) {
      // The arrow centred on its own line, the text centred under it.
      lv_obj_set_size(s.third, third_w_, text_h);
      lv_obj_set_pos(s.third, s.third_x, s.third_y);
      lv_obj_set_style_text_align(s.third, LV_TEXT_ALIGN_CENTER, LV_PART_MAIN);
      if (!arrow)
        return;
      lv_obj_set_pos(s.arrow, s.third_x + (third_w_ - side) / 2, s.arrow_y + (text_h - side) / 2);
      lv_obj_remove_flag(s.arrow, LV_OBJ_FLAG_HIDDEN);
      lv_obj_invalidate(s.arrow);
      return;
    }
    const int32_t group = std::min<int32_t>(third_w_, tw + (arrow ? side + ARROW_GAP : 0));
    const int32_t gx = s.third_x + (fit_.vertical ? third_w_ - group : (third_w_ - group) / 2);
    lv_obj_set_size(s.third, tw, text_h);
    lv_obj_set_pos(s.third, gx + group - tw, s.third_y);
    lv_obj_set_style_text_align(s.third, LV_TEXT_ALIGN_LEFT, LV_PART_MAIN);
    if (!arrow)
      return;
    lv_obj_set_pos(s.arrow, gx, s.third_y + (text_h - side) / 2);
    lv_obj_remove_flag(s.arrow, LV_OBJ_FLAG_HIDDEN);
    lv_obj_invalidate(s.arrow);
  }

  void draw_arrow_(lv_event_t *e, const Slot &s) {
    if (std::isnan(s.arrow_degrees))
      return;
    lv_layer_t *layer = lv_event_get_layer(e);
    lv_area_t a;
    lv_obj_get_coords(s.arrow, &a);
    const float r = (a.x2 - a.x1 + 1) / 2.0f;
    const float cx = a.x1 + r, cy = a.y1 + r;
    const float rad = static_cast<float>(s.arrow_degrees) * static_cast<float>(M_PI) / 180.0f;
    const float ux = std::sin(rad), uy = -std::cos(rad);  // towards the head; up is north
    const float px = -uy, py = ux;                       // across
    const float head = r * 0.9f, half = r * 0.6f;
    const lv_color_t color = colors_.muted;
    auto p = [](float x, float y) {
      // lv_value_precise_t is an integer unless LV_USE_FLOAT is set.
      return lv_point_precise_t{static_cast<lv_value_precise_t>(std::lround(x)),
                                static_cast<lv_value_precise_t>(std::lround(y))};
    };
    lv_draw_line_dsc_t line;
    lv_draw_line_dsc_init(&line);
    line.color = color;
    line.opa = LV_OPA_COVER;
    line.width = std::max<int32_t>(2, static_cast<int32_t>(r / 4));
    line.p1 = p(cx - ux * r, cy - uy * r);
    line.p2 = p(cx + ux * (r - head * 0.8f), cy + uy * (r - head * 0.8f));
    lv_draw_line(layer, &line);
    lv_draw_triangle_dsc_t tri;
    lv_draw_triangle_dsc_init(&tri);
    tri.color = color;
    tri.opa = LV_OPA_COVER;
    const float bx = cx + ux * (r - head), by = cy + uy * (r - head);
    tri.p[0] = p(cx + ux * r, cy + uy * r);
    tri.p[1] = p(bx + px * half, by + py * half);
    tri.p[2] = p(bx - px * half, by - py * half);
    lv_draw_triangle(layer, &tri);
  }

  void fill_mask_(int8_t icon) {
    Mask &m = masks_[icon];
    if (m.side == mask_side_ || mask_side_ <= 0)
      return;
    esphelm::icon::rasterize(ws::ICONS[icon], mask_side_, m.pixels);
    m.side = mask_side_;
    m.dsc.header.magic = LV_IMAGE_HEADER_MAGIC;
    m.dsc.header.cf = LV_COLOR_FORMAT_A8;
    m.dsc.header.w = mask_side_;
    m.dsc.header.h = mask_side_;
    m.dsc.header.stride = mask_side_;
    m.dsc.data_size = m.pixels.size();
    m.dsc.data = m.pixels.data();
  }

  void drop_masks_() {
    for (Mask &m : masks_) {
      if (m.side != 0)
        lv_image_cache_drop(&m.dsc);
      m.pixels.clear();
      m.pixels.shrink_to_fit();
      m.side = 0;
      m.dsc = lv_image_dsc_t{};
    }
  }

  void draw_icon_(lv_event_t *e, const Slot &s) {
    if (s.icon_value == ws::NONE)
      return;
    const Mask &m = masks_[s.icon_value];
    if (m.side == 0)
      return;
    lv_layer_t *layer = lv_event_get_layer(e);
    lv_area_t a;
    lv_obj_get_coords(s.icon, &a);
    lv_draw_image_dsc_t img;
    lv_draw_image_dsc_init(&img);
    img.src = &m.dsc;
    img.recolor = stale_ ? colors_.muted : colors_.text;  // an A8 image is drawn in this colour
    img.recolor_opa = LV_OPA_COVER;
    lv_area_t box{a.x1, a.y1, a.x1 + m.side - 1, a.y1 + m.side - 1};
    lv_draw_image(layer, &img, &box);
  }

  struct Mask {
    int32_t side{0};
    std::vector<uint8_t> pixels;
    lv_image_dsc_t dsc{};
  };

  std::string id_;
  esphelm::ForecastConfig cfg_;
  Colors colors_;
  Fonts fonts_;
  lv_obj_t *cell_;
  const ef::Store *store_;
  std::function<bool(int64_t &)> utc_now_;
  esphelm::wallclock::Tz tz_;
  const esphelm::units::UnitDef *temperature_unit_{nullptr}, *wind_unit_{nullptr};

  lv_obj_t *caption_, *empty_;
  Slot slots_[esphelm::sizes::FORECAST_MAX_DAYS];
  Mask masks_[ws::ICON_COUNT];
  ef::Fit fit_{1, false, false, 0};
  int32_t mask_side_{0};
  int32_t third_w_{0};
  int wind_lines_{1};  // 2: the wind's arrow on its own line above the text  // the third line's width, for the wind's shorter forms
  bool stale_{false};

  uint32_t last_check_ms_{0};
  uint32_t drawn_version_{UINT32_MAX};
  bool drawn_known_{false}, drawn_stale_{false};
  int64_t drawn_today_{0};
};

std::unique_ptr<Widget> make_forecast_widget(lv_obj_t *cell, const esphelm::Tile &tile, const WidgetEnv &env) {
  return std::make_unique<ForecastWidget>(cell, tile, env);
}

}  // namespace esphelm_runtime
}  // namespace esphome

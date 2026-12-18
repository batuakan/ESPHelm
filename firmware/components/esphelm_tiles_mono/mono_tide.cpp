// The mono tide tile (ADR-0057). Shared helpers: mono_common.h, mono_draw.h; maths, text, layout
// and the curve's geometry: esphelm_tide.h.
#include "mono_common.h"
#include "mono_draw.h"

#include <algorithm>
#include <cmath>
#include <cstring>

#include "esphome/components/esphelm_runtime/esphelm_sizes.h"
#include "esphome/components/esphelm_runtime/esphelm_tide.h"

namespace esphome {
namespace esphelm_runtime {
namespace mono {

namespace et = esphelm::tide;

namespace {
constexpr uint32_t CHECK_INTERVAL_MS = 1000;  // a new answer, a new minute, getting old
constexpr int32_t DASH = 4;                    // the past's dashes and gaps, px

/// The curve of the tile being drawn, shared by every tide tile (as in the colour set).
et::Plot &shared_plot() {
  static et::Plot plot;
  return plot;
}
}  // namespace

/**
 * The colour tide tile in the ink, laid out the same (esphelm::tide::fit()): the caption with the
 * height now and a triangle for rising or falling, the curve (solid ahead of now, dashed behind,
 * no water under it: a 1-bit panel has no faint fill), now as a dashed line and a dot, the times
 * of the highs and lows, and the next high and low as text. An answer older than TIDE_STALE_HOURS
 * is drawn dashed throughout. Redraws when the answer or the minute changes. Memory: 7 LVGL
 * objects; the curve's buffer is shared by all tide tiles (about 2.4 KB).
 */
class TideWidget : public Widget {
 public:
  TideWidget(lv_obj_t *cell, const esphelm::Tile &tile, const WidgetEnv &env)
      : id_(tile.id), cfg_(tile.tide), colors_(env.colors), font_(env.fonts.small), cell_(cell),
        store_(env.tide), utc_now_(env.utc_now), tz_(env.time_zone) {
    caption_ = label(cell, font_, tile.data.label);
    lv_label_set_long_mode(caption_, LV_LABEL_LONG_MODE_DOTS);
    now_ = label(cell, font_, "");
    lv_obj_set_style_text_align(now_, LV_TEXT_ALIGN_RIGHT, LV_PART_MAIN);
    trend_ = lv_obj_create(cell);
    lv_obj_remove_style_all(trend_);
    lv_obj_remove_flag(trend_, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_add_event_cb(
        trend_, [](lv_event_t *e) { static_cast<TideWidget *>(lv_event_get_user_data(e))->draw_trend_(e); },
        LV_EVENT_DRAW_MAIN, this);
    plot_ = lv_obj_create(cell);
    lv_obj_remove_style_all(plot_);
    lv_obj_remove_flag(plot_, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_add_event_cb(
        plot_, [](lv_event_t *e) { static_cast<TideWidget *>(lv_event_get_user_data(e))->draw_plot_(e); },
        LV_EVENT_DRAW_MAIN, this);
    for (auto *&r : rows_) {
      r = label(cell, font_, "");
      lv_label_set_long_mode(r, LV_LABEL_LONG_MODE_DOTS);
    }
    empty_ = label(cell, font_, "No tide");
  }

  const std::string &id() const override { return id_; }
  void paths(std::vector<std::string> &out) const override {}  // the runtime keeps the tide
  void on_value(const std::string &path, ArduinoJson::JsonVariantConst value, uint32_t now) override {}

  void layout_done() override {
    const int32_t w = lv_obj_get_content_width(cell_);
    const int32_t h = lv_obj_get_content_height(cell_);
    const int32_t text_h = line_height(font_);
    line_ = text_h + 2;
    fit_ = et::fit(w, h, line_, line_);
    const int32_t tri = std::max<int32_t>(8, text_h * 3 / 5);
    const int32_t now_w = text_width("-88.8 ft", font_);
    lv_obj_set_size(trend_, tri, tri);
    lv_obj_set_pos(trend_, w - tri, (text_h - tri) / 2);
    lv_obj_set_size(now_, now_w, text_h);
    lv_obj_set_pos(now_, w - tri - 4 - now_w, 0);
    lv_obj_set_size(caption_, std::max<int32_t>(10, w - tri - 8 - now_w), text_h);
    lv_obj_set_pos(caption_, 0, 0);
    const int32_t avail = std::max<int32_t>(0, h - line_);
    if (fit_.plot > 0) {
      lv_obj_remove_flag(plot_, LV_OBJ_FLAG_HIDDEN);
      lv_obj_set_size(plot_, w, fit_.plot);
      lv_obj_set_pos(plot_, 0, line_);
    } else {
      lv_obj_add_flag(plot_, LV_OBJ_FLAG_HIDDEN);
    }
    const int32_t rows_y = fit_.plot > 0 ? line_ + fit_.plot : line_ + std::max<int32_t>(0, (avail - fit_.rows * line_) / 2);
    for (int i = 0; i < 2; i++) {
      lv_obj_t *r = rows_[i];
      // One row holds both texts side by side; else one text per row.
      if (i >= (fit_.one_row ? 2 : fit_.rows)) {
        lv_obj_add_flag(r, LV_OBJ_FLAG_HIDDEN);
        continue;
      }
      lv_obj_remove_flag(r, LV_OBJ_FLAG_HIDDEN);
      if (fit_.one_row) {
        lv_obj_set_size(r, w / 2, text_h);
        lv_obj_set_pos(r, i == 0 ? 0 : w - w / 2, rows_y + 1);
        lv_obj_set_style_text_align(r, i == 0 ? LV_TEXT_ALIGN_LEFT : LV_TEXT_ALIGN_RIGHT, LV_PART_MAIN);
      } else {
        lv_obj_set_size(r, w, text_h);
        lv_obj_set_pos(r, 0, rows_y + 1 + i * line_);
        lv_obj_set_style_text_align(r, LV_TEXT_ALIGN_LEFT, LV_PART_MAIN);
      }
    }
    lv_obj_align(empty_, LV_ALIGN_CENTER, 0, line_ / 2);
    drawn_version_ = UINT32_MAX;
    last_check_ms_ = 0;
  }

  void tick(uint32_t now) override {
    if (last_check_ms_ != 0 && now - last_check_ms_ < CHECK_INTERVAL_MS)
      return;
    last_check_ms_ = now;
    int64_t utc = 0;
    const bool known = utc_now_ && utc_now_(utc);
    const int64_t minute = known ? esphelm::wallclock::floor_div(utc, 60) : -1;
    const uint32_t version = store_ != nullptr ? store_->version : 0;
    if (version == drawn_version_ && minute == drawn_minute_)
      return;
    drawn_version_ = version;
    drawn_minute_ = minute;
    utc_ = minute * 60;
    redraw_(known);
  }

 protected:
  const et::Data *data_() const { return store_ != nullptr && store_->has ? &store_->data : nullptr; }

  static void set_text_(lv_obj_t *l, const std::string &text) {
    if (std::strcmp(lv_label_get_text(l), text.c_str()) != 0)
      lv_label_set_text(l, text.c_str());
  }

  void redraw_(bool known) {
    const et::Data *d = data_();
    double level = NAN;
    covered_ = false;
    rising_ = -1;
    stale_ = false;
    std::string rows[2];
    if (known && d != nullptr) {
      const et::Series s = et::series(*d);
      covered_ = et::level_at(s, static_cast<double>(utc_), level);
      stale_ = utc_ - d->updated > static_cast<int64_t>(esphelm::sizes::TIDE_STALE_HOURS) * 3600;
      if (covered_) {
        rising_ = et::rising(s, d->extremes, d->extreme_count, static_cast<double>(utc_));
        const et::Extreme *high, *low;
        et::next(d->extremes, d->extreme_count, static_cast<double>(utc_), high, low);
        const et::Extreme *first = high, *second = low;
        if (first == nullptr || (second != nullptr && second->time < first->time))
          std::swap(first, second);
        int n = 0;
        for (const et::Extreme *e : {first, second}) {
          if (e == nullptr)
            continue;
          const std::string time = et::time(e->time, esphelm::wallclock::offset(tz_, e->time), cfg_.hour12);
          rows[n++] = et::extreme_text(e->high, time, et::height(e->level, cfg_.feet), fit_.long_text);
        }
      }
    }
    set_text_(now_, covered_ ? et::height(level, cfg_.feet) : "");
    if (fit_.plot == 0 && fit_.rows == 1) {
      set_text_(rows_[0], rows[1].empty() ? rows[0] : rows[0] + "  " + rows[1]);  // one line, both
      set_text_(rows_[1], "");
    } else {
      for (int i = 0; i < 2; i++)
        set_text_(rows_[i], rows[i]);
    }
    set_text_(empty_, known ? "No tide" : "No clock");
    if (covered_)
      lv_obj_add_flag(empty_, LV_OBJ_FLAG_HIDDEN);
    else
      lv_obj_remove_flag(empty_, LV_OBJ_FLAG_HIDDEN);
    lv_obj_invalidate(trend_);
    lv_obj_invalidate(plot_);
  }

  void draw_trend_(lv_event_t *e) {
    if (!covered_ || rising_ < 0)
      return;
    lv_area_t a;
    lv_obj_get_coords(trend_, &a);
    const float x1 = a.x1, x2 = a.x2 + 1, mx = (x1 + x2) / 2;
    const float top = a.y1 + (a.y2 - a.y1) * 0.15f, bottom = a.y2 + 1 - (a.y2 - a.y1) * 0.15f;
    lv_layer_t *layer = lv_event_get_layer(e);
    if (rising_ == 1)
      draw::triangle(layer, colors_.text, mx, top, x2, bottom, x1, bottom);
    else
      draw::triangle(layer, colors_.text, x1, top, x2, top, mx, bottom);
  }

  /// A drawing coordinate: rounded to the pixel unless LVGL draws with floats.
  static lv_value_precise_t pt_(float v) {
#if LV_USE_FLOAT
    return v;
#else
    return static_cast<lv_value_precise_t>(std::lround(v));
#endif
  }

  void draw_plot_(lv_event_t *e) {
    const et::Data *d = data_();
    if (d == nullptr || !covered_)
      return;
    lv_layer_t *layer = lv_event_get_layer(e);
    lv_area_t a;
    lv_obj_get_coords(plot_, &a);
    const int32_t w = lv_area_get_width(&a), h = lv_area_get_height(&a);
    const int32_t text_h = line_height(font_);
    et::Plot &p = shared_plot();
    if (!et::plot(*d, utc_, w, h, fit_.labels ? text_h + 2 : 3, p))
      return;
    const lv_color_t ink = colors_.text;
    lv_draw_line_dsc_t l;
    lv_draw_line_dsc_init(&l);
    l.color = ink;
    l.opa = LV_OPA_COVER;
    l.width = 2;
    for (int i = 0; i + 1 < p.count; i++) {
      const bool past = stale_ || (p.now_index >= 0 && i < p.now_index);
      l.dash_width = past ? DASH : 0;
      l.dash_gap = past ? DASH : 0;
      l.p1 = {pt_(a.x1 + p.points[i].x), pt_(a.y1 + p.points[i].y)};
      l.p2 = {pt_(a.x1 + p.points[i + 1].x), pt_(a.y1 + p.points[i + 1].y)};
      lv_draw_line(layer, &l);
    }
    if (fit_.labels) {
      for (int i = 0; i < p.mark_count; i++) {
        const et::Extreme *x = p.mark_of[i];
        const std::string time = et::time(x->time, esphelm::wallclock::offset(tz_, x->time), cfg_.hour12);
        const int32_t tw = text_width(time.c_str(), font_) + 4;
        const int32_t cx = std::clamp<int32_t>(static_cast<int32_t>(std::lround(p.marks[i].x)), tw / 2, w - tw / 2);
        const int32_t my = static_cast<int32_t>(std::lround(p.marks[i].y));
        const int32_t cy = x->high ? std::max<int32_t>(text_h / 2, my - text_h / 2 - 3)
                                   : std::min<int32_t>(h - text_h / 2, my + text_h / 2 + 4);
        draw::text(layer, ink, time.c_str(), font_, a.x1 + cx, a.y1 + cy);
      }
    }
    if (p.now_index < 0)
      return;
    const et::PlotPoint &n = p.points[p.now_index];
    lv_draw_line_dsc_t v;
    lv_draw_line_dsc_init(&v);
    v.color = ink;
    v.opa = LV_OPA_COVER;
    v.width = 1;
    v.dash_width = 2;
    v.dash_gap = 3;
    v.p1 = {pt_(a.x1 + n.x), static_cast<lv_value_precise_t>(a.y1)};
    v.p2 = {pt_(a.x1 + n.x), static_cast<lv_value_precise_t>(a.y2)};
    lv_draw_line(layer, &v);
    const int32_t r = std::max<int32_t>(3, text_h / 4);
    lv_draw_rect_dsc_t dot;
    lv_draw_rect_dsc_init(&dot);
    dot.radius = LV_RADIUS_CIRCLE;
    dot.bg_color = ink;
    dot.bg_opa = LV_OPA_COVER;
    dot.border_color = colors_.background;
    dot.border_width = 2;
    dot.border_opa = LV_OPA_COVER;
    const int32_t cx = a.x1 + static_cast<int32_t>(std::lround(n.x)), cy = a.y1 + static_cast<int32_t>(std::lround(n.y));
    lv_area_t da{cx - r, cy - r, cx + r, cy + r};
    lv_draw_rect(layer, &dot, &da);
  }

  std::string id_;
  esphelm::TideConfig cfg_;
  Colors colors_;
  const lv_font_t *font_;
  lv_obj_t *cell_;
  const et::Store *store_;
  std::function<bool(int64_t &)> utc_now_;
  esphelm::wallclock::Tz tz_;

  lv_obj_t *caption_, *now_, *trend_, *plot_, *empty_;
  lv_obj_t *rows_[2];
  et::Fit fit_{0, 0, false, false, false};
  int32_t line_{0};

  int64_t utc_{0};
  bool covered_{false}, stale_{false};
  int rising_{-1};
  uint32_t last_check_ms_{0};
  uint32_t drawn_version_{UINT32_MAX};
  int64_t drawn_minute_{-2};
};

std::unique_ptr<Widget> make_tide(lv_obj_t *cell, const esphelm::Tile &tile, const WidgetEnv &env) {
  return std::make_unique<TideWidget>(cell, tile, env);
}

}  // namespace mono
}  // namespace esphelm_runtime
}  // namespace esphome

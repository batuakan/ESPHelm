// The mono performance and tack tiles (ADR-0062). Shared helpers: mono_common.h; their values:
// sailing_values.h.
#include "mono_common.h"

#include <algorithm>

#include "esphome/components/esphelm_runtime/sailing_values.h"
#include "esphome/core/hal.h"

namespace esphome {
namespace esphelm_runtime {
namespace mono {

namespace {

void show(lv_obj_t *o, bool on) {
  if (on)
    lv_obj_remove_flag(o, LV_OBJ_FLAG_HIDDEN);
  else
    lv_obj_add_flag(o, LV_OBJ_FLAG_HIDDEN);
}

lv_obj_t *make_box(lv_obj_t *parent) {
  lv_obj_t *o = lv_obj_create(parent);
  lv_obj_remove_style_all(o);
  lv_obj_remove_flag(o, LV_OBJ_FLAG_CLICKABLE);
  return o;
}

}  // namespace

/**
 * The colour performance tile's layout in the ink: the % over an outlined bar filled solid, the
 * same rows. The %'s zone shows as the tile's frame, as on a value tile: warn a heavy frame, alarm
 * inverted. Memory: 12 LVGL objects.
 */
class PerformanceWidget : public Widget {
 public:
  PerformanceWidget(lv_obj_t *cell, const esphelm::Tile &tile, const WidgetEnv &env)
      : id_(tile.id), fonts_(env.fonts), cell_(cell), frame_(cell, env.colors) {
    v_.init(tile, env, millis());
    caption_ = label(cell, env.fonts.small, v_.caption);
    lv_label_set_long_mode(caption_, LV_LABEL_LONG_MODE_DOTS);
    percent_ = label(cell, env.fonts.value, "--%");
    track_ = make_box(cell);
    lv_obj_set_style_border_opa(track_, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_border_width(track_, 2, LV_PART_MAIN);
    fill_ = make_box(track_);
    lv_obj_set_style_bg_opa(fill_, LV_OPA_COVER, LV_PART_MAIN);
    for (int i = 0; i < 3; i++) {
      left_[i] = label(cell, env.fonts.small, "");
      right_[i] = label(cell, env.fonts.small, "");
    }
    hint_ = label(cell, env.fonts.small, "");
    recolour_();
  }
  const std::string &id() const override { return id_; }
  void paths(std::vector<std::string> &out) const override { v_.paths(out); }

  void layout_done() override {
    namespace s = esphelm::sailing;
    const int32_t w = lv_obj_get_content_width(cell_);
    const int32_t h = lv_obj_get_content_height(cell_);
    const bool want[s::PERF_ROWS] = {true, true, true, true, true};
    const lv_font_t *f;
    rows_ = sailing_rows(fonts_, w, h, want, s::PERFORMANCE_DROP, s::PERF_ROWS, f);
    for (lv_obj_t *l : {caption_, hint_})
      lv_obj_set_style_text_font(l, f, LV_PART_MAIN);
    for (int i = 0; i < 3; i++) {
      lv_obj_set_style_text_font(left_[i], f, LV_PART_MAIN);
      lv_obj_set_style_text_font(right_[i], f, LV_PART_MAIN);
    }
    show(caption_, rows_.show[s::PERF_CAPTION]);
    lv_obj_set_width(caption_, w);
    lv_obj_align(caption_, LV_ALIGN_TOP_LEFT, 0, 0);
    const int32_t bar_h = std::max<int32_t>(10, rows_.height / 8);
    const int32_t gap = std::max<int32_t>(2, bar_h / 3);
    const lv_font_t *pf = fit_font(fonts_, "100%", w, rows_.height - bar_h - 2 * gap);
    lv_obj_set_style_text_font(percent_, pf, LV_PART_MAIN);
    const int32_t text_h = line_height(pf);
    const int32_t block = text_h + gap + bar_h;
    const int32_t y0 = rows_.top + std::max<int32_t>(0, (rows_.height - block) / 2);
    lv_obj_align(percent_, LV_ALIGN_TOP_MID, 0, y0);
    lv_obj_set_size(track_, w, bar_h);
    lv_obj_set_pos(track_, 0, y0 + text_h + gap);
    // Inside the 2 px outline, 2 px clear of it (1 px on a thin bar, so the fill keeps 4 px).
    const int32_t clear = bar_h >= 16 ? 2 : 1;
    inner_w_ = std::max<int32_t>(0, w - 4 - 2 * clear);
    w_ = w;
    lv_obj_set_size(fill_, 0, std::max<int32_t>(0, bar_h - 4 - 2 * clear));
    lv_obj_set_pos(fill_, clear, clear);
    int32_t ry = rows_.top + rows_.height;
    const int rows[3] = {s::PERF_SPEED, s::PERF_VMG, s::PERF_ANGLE};
    for (int i = 0; i < 3; i++) {
      const bool on = rows_.show[rows[i]];
      row_on_[i] = on;
      lv_obj_align(left_[i], LV_ALIGN_TOP_LEFT, 0, ry);
      lv_obj_align(right_[i], LV_ALIGN_TOP_RIGHT, 0, ry);
      if (on)
        ry += rows_.line;
    }
    show(hint_, rows_.show[s::PERF_HINT]);
    lv_obj_align(hint_, LV_ALIGN_TOP_MID, 0, ry);
    draw_();
  }

  void on_value(const std::string &path, ArduinoJson::JsonVariantConst v, uint32_t now) override {
    v_.on_value(path, v, now);
  }
  void tick(uint32_t now) override {
    if (v_.due(now))
      draw_();
  }

 protected:
  void recolour_() {
    lv_obj_set_style_border_color(track_, frame_.ink(), LV_PART_MAIN);
    lv_obj_set_style_bg_color(fill_, frame_.ink(), LV_PART_MAIN);
  }
  void draw_() {
    set_text(percent_, shown_[0], v_.percent);
    set_text(left_[0], shown_[1], v_.speed);
    set_text(right_[0], shown_[2], v_.speed_target);
    set_text(left_[1], shown_[3], v_.vmg);
    set_text(right_[1], shown_[4], v_.vmg_target);
    set_text(left_[2], shown_[5], v_.angle);
    set_text(right_[2], shown_[6], v_.angle_target);
    set_text(hint_, shown_[7], v_.hint);
    for (int i = 0; i < 3; i++)
      show_row(left_[i], right_[i], row_on_[i], w_);
    esphelm::ZoneState state = esphelm::ZoneState::NORMAL;
    const bool zoned = v_.zone(state);
    if (frame_.show(zoned, state))
      recolour_();
    lv_obj_set_width(fill_, static_cast<int32_t>(inner_w_ * v_.fraction + 0.5));
  }

  std::string id_;
  Fonts fonts_;
  lv_obj_t *cell_;
  Frame frame_;
  PerformanceValues v_;
  esphelm::sailing::Rows rows_;
  lv_obj_t *caption_, *percent_, *track_, *fill_, *hint_;
  lv_obj_t *left_[3], *right_[3];
  int32_t inner_w_{0};
  int32_t w_{0};
  bool row_on_[3]{};
  std::string shown_[8];
};

/**
 * The tack helper in the ink: the colour tile's rows; "Tack now" inverted across the tile.
 * Memory: 9 LVGL objects.
 */
class TackWidget : public Widget {
 public:
  TackWidget(lv_obj_t *cell, const esphelm::Tile &tile, const WidgetEnv &env)
      : id_(tile.id), colors_(env.colors), fonts_(env.fonts), cell_(cell) {
    v_.init(tile, env, millis());
    caption_ = label(cell, env.fonts.small, v_.caption);
    heading_ = label(cell, env.fonts.value, "--");
    advice_bg_ = make_box(cell);
    lv_obj_set_style_bg_opa(advice_bg_, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_bg_color(advice_bg_, colors_.text, LV_PART_MAIN);
    advice_ = label(cell, env.fonts.small, "");
    advice_right_ = label(cell, env.fonts.small, "");
    after_ = label(cell, env.fonts.small, "");
    mark_ = label(cell, env.fonts.small, "");
    mark_bearing_ = label(cell, env.fonts.small, "");
  }
  const std::string &id() const override { return id_; }
  void paths(std::vector<std::string> &out) const override { v_.paths(out); }

  void layout_done() override {
    namespace s = esphelm::sailing;
    const int32_t w = lv_obj_get_content_width(cell_);
    const int32_t h = lv_obj_get_content_height(cell_);
    const bool want[s::TACK_ROWS] = {true, true, true, true};
    const lv_font_t *f;
    rows_ = sailing_rows(fonts_, w, h, want, s::TACK_DROP, s::TACK_ROWS, f);
    for (lv_obj_t *l : {caption_, advice_, advice_right_, after_, mark_, mark_bearing_})
      lv_obj_set_style_text_font(l, f, LV_PART_MAIN);
    show(caption_, rows_.show[s::TACK_CAPTION]);
    lv_obj_align(caption_, LV_ALIGN_TOP_LEFT, 0, 0);
    const lv_font_t *hf = fit_font(fonts_, "888\xC2\xB0", w, rows_.height);
    lv_obj_set_style_text_font(heading_, hf, LV_PART_MAIN);
    lv_obj_align(heading_, LV_ALIGN_TOP_MID, 0,
                 rows_.top + std::max<int32_t>(0, (rows_.height - line_height(hf)) / 2));
    int32_t ry = rows_.top + rows_.height;
    advice_shown_ = rows_.show[s::TACK_ADVICE];
    lv_obj_align(advice_, LV_ALIGN_TOP_LEFT, 0, ry);
    lv_obj_align(advice_right_, LV_ALIGN_TOP_RIGHT, 0, ry);
    const int32_t pad = lv_obj_get_style_pad_left(cell_, LV_PART_MAIN);
    lv_obj_set_size(advice_bg_, w + 2 * pad, rows_.line);
    lv_obj_set_pos(advice_bg_, -pad, ry);
    lv_obj_move_background(advice_bg_);
    if (advice_shown_)
      ry += rows_.line;
    show(after_, rows_.show[s::TACK_AFTER]);
    lv_obj_align(after_, LV_ALIGN_TOP_LEFT, 0, ry);
    if (rows_.show[s::TACK_AFTER])
      ry += rows_.line;
    mark_shown_ = rows_.show[s::TACK_MARK];
    w_ = w;
    lv_obj_align(mark_, LV_ALIGN_TOP_LEFT, 0, ry);
    lv_obj_align(mark_bearing_, LV_ALIGN_TOP_RIGHT, 0, ry);
    draw_();
  }

  void on_value(const std::string &path, ArduinoJson::JsonVariantConst v, uint32_t now) override {
    v_.on_value(path, v, now);
  }
  void tick(uint32_t now) override {
    if (v_.due(now))
      draw_();
  }

 protected:
  void draw_() {
    set_text(caption_, shown_[0], v_.caption);
    set_text(heading_, shown_[1], v_.heading);
    set_text(advice_, shown_[2], v_.advice);
    set_text(advice_right_, shown_[3], v_.advice_right);
    set_text(after_, shown_[4], v_.after);
    set_text(mark_, shown_[5], v_.mark);
    set_text(mark_bearing_, shown_[6], v_.mark_bearing);
    show_row(advice_, advice_right_, advice_shown_, w_);
    show_row(mark_, mark_bearing_, mark_shown_, w_);
    const bool now = v_.tack_now && advice_shown_;
    show(advice_bg_, now);
    const lv_color_t ink = now ? colors_.background : colors_.text;
    lv_obj_set_style_text_color(advice_, ink, LV_PART_MAIN);
    lv_obj_set_style_text_color(advice_right_, ink, LV_PART_MAIN);
  }

  std::string id_;
  Colors colors_;
  Fonts fonts_;
  lv_obj_t *cell_;
  TackValues v_;
  esphelm::sailing::Rows rows_;
  lv_obj_t *caption_, *heading_, *advice_bg_, *advice_, *advice_right_, *after_, *mark_, *mark_bearing_;
  bool advice_shown_{false};
  bool mark_shown_{false};
  int32_t w_{0};
  std::string shown_[7];
};

std::unique_ptr<Widget> make_performance(lv_obj_t *cell, const esphelm::Tile &tile, const WidgetEnv &env) {
  return std::make_unique<PerformanceWidget>(cell, tile, env);
}

std::unique_ptr<Widget> make_tack(lv_obj_t *cell, const esphelm::Tile &tile, const WidgetEnv &env) {
  return std::make_unique<TackWidget>(cell, tile, env);
}

}  // namespace mono
}  // namespace esphelm_runtime
}  // namespace esphome

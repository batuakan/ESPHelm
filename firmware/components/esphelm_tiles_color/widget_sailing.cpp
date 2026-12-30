// The performance and tack tiles (ADR-0062). Shared helpers: widget_common.h; their values:
// sailing_values.h.
#include "esphome/core/defines.h"

#ifdef USE_ESPHELM_EXTRA_TILES  // extra_tiles: false leaves the tile out (ADR-0064)

#include "widget_common.h"

#include <algorithm>

#include "esphome/components/esphelm_runtime/sailing_values.h"
#include "esphome/core/hal.h"

namespace esphome {
namespace esphelm_runtime {

namespace {

void show(lv_obj_t *o, bool on) {
  if (on)
    lv_obj_set_hidden(o, false);
  else
    lv_obj_set_hidden(o, true);
}

lv_obj_t *make_box(lv_obj_t *parent) {
  lv_obj_t *o = lv_obj_create(parent);
  lv_obj_remove_style_all(o);
  lv_obj_set_clickable(o, false);
  lv_obj_set_style_bg_opa(o, LV_OPA_COVER, LV_PART_MAIN);
  return o;
}

}  // namespace

/**
 * Performance: the caption above, the polar % big in its zone's colour with a bar under it, then
 * the speed, VMG and true wind angle against their targets and the steering hint. Rows drop from
 * the bottom up as sailing_rows() says. Value changes only set texts and the bar's width.
 * Memory: 12 LVGL objects.
 */
class PerformanceWidget : public Widget {
 public:
  PerformanceWidget(lv_obj_t *cell, const esphelm::Tile &tile, const WidgetEnv &env)
      : id_(tile.id), colors_(env.colors), fonts_(env.fonts), cell_(cell), night_(env.night) {
    v_.init(tile, env, millis());
    const Colors &c = colors_;
    lv_obj_set_clickable(cell, false);
    caption_ = make_label(cell, env.fonts.small, c.muted, v_.caption);
    lv_label_set_long_mode(caption_, LV_LABEL_LONG_MODE_DOTS);
    percent_ = make_label(cell, env.fonts.value, c.text, "--%");
    track_ = make_box(cell);
    lv_obj_set_style_bg_color(track_, c.muted, LV_PART_MAIN);
    lv_obj_set_style_bg_opa(track_, LV_OPA_40, LV_PART_MAIN);
    fill_ = make_box(track_);
    for (int i = 0; i < 3; i++) {
      left_[i] = make_label(cell, env.fonts.small, c.text, "");
      right_[i] = make_label(cell, env.fonts.small, c.muted, "");
    }
    hint_ = make_label(cell, env.fonts.small, c.accent, "");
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
    // The band: the % over its bar.
    const int32_t bar_h = std::max<int32_t>(4, rows_.height / 10);
    const int32_t gap = std::max<int32_t>(2, bar_h / 2);
    const lv_font_t *pf = fit_font(fonts_, "100%", w, rows_.height - bar_h - 2 * gap);
    lv_obj_set_style_text_font(percent_, pf, LV_PART_MAIN);
    const int32_t text_h = line_height(pf);
    const int32_t block = text_h + gap + bar_h;
    const int32_t y0 = rows_.top + std::max<int32_t>(0, (rows_.height - block) / 2);
    lv_obj_align(percent_, LV_ALIGN_TOP_MID, 0, y0);
    bar_w_ = w;
    w_ = w;
    lv_obj_set_size(track_, w, bar_h);
    lv_obj_set_pos(track_, 0, y0 + text_h + gap);
    lv_obj_set_style_radius(track_, bar_h / 2, LV_PART_MAIN);
    lv_obj_set_style_radius(fill_, bar_h / 2, LV_PART_MAIN);
    lv_obj_set_height(fill_, bar_h);
    // The rows below.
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
  /// The %'s colour: its zone's, the text colour when normal (dim at night would look stale),
  /// muted when unknown.
  lv_color_t zone_color_() const {
    if (!v_.live)
      return colors_.muted;
    esphelm::ZoneState state = esphelm::ZoneState::NORMAL;
    if (!v_.zone(state) || state == esphelm::ZoneState::NORMAL)
      return night_ ? colors_.text : colors_.zone[0];
    return colors_.zone[static_cast<int>(state)];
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
    const lv_color_t zc = zone_color_();
    lv_obj_set_style_text_color(percent_, v_.live ? colors_.text : colors_.muted, LV_PART_MAIN);
    lv_obj_set_style_bg_color(fill_, zc, LV_PART_MAIN);
    lv_obj_set_width(fill_, static_cast<int32_t>(bar_w_ * v_.fraction + 0.5));
  }

  std::string id_;
  Colors colors_;
  Fonts fonts_;
  lv_obj_t *cell_;
  bool night_;
  PerformanceValues v_;
  esphelm::sailing::Rows rows_;
  lv_obj_t *caption_, *percent_, *track_, *fill_, *hint_;
  lv_obj_t *left_[3], *right_[3];
  int32_t bar_w_{0};
  int32_t w_{0};
  bool row_on_[3]{};
  std::string shown_[8];
};

/**
 * Tack and gybe helper: "After tack" above, the heading after the tack big, then the advice
 * ("Layline 0.82 nm  6 min", "Laying the mark", "Tack now"), the leg after it and the mark.
 * "Tack now" stands out in the warn colour. Memory: 9 LVGL objects.
 */
class TackWidget : public Widget {
 public:
  TackWidget(lv_obj_t *cell, const esphelm::Tile &tile, const WidgetEnv &env)
      : id_(tile.id), colors_(env.colors), fonts_(env.fonts), cell_(cell) {
    v_.init(tile, env, millis());
    const Colors &c = colors_;
    lv_obj_set_clickable(cell, false);
    caption_ = make_label(cell, env.fonts.small, c.muted, v_.caption);
    heading_ = make_label(cell, env.fonts.value, c.text, "--");
    advice_bg_ = make_box(cell);
    advice_ = make_label(cell, env.fonts.small, c.text, "");
    advice_right_ = make_label(cell, env.fonts.small, c.text, "");
    after_ = make_label(cell, env.fonts.small, c.muted, "");
    mark_ = make_label(cell, env.fonts.small, c.muted, "");
    mark_bearing_ = make_label(cell, env.fonts.small, c.muted, "");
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
    const bool adv = rows_.show[s::TACK_ADVICE];
    show(advice_bg_, false);
    lv_obj_align(advice_, LV_ALIGN_TOP_LEFT, 0, ry);
    lv_obj_align(advice_right_, LV_ALIGN_TOP_RIGHT, 0, ry);
    // "Tack now": a band across the tile behind the advice row, a little wider than the text.
    const int32_t pad = lv_obj_get_style_pad_left(cell_, LV_PART_MAIN);
    lv_obj_set_size(advice_bg_, w + 2 * pad, rows_.line);
    lv_obj_set_pos(advice_bg_, -pad, ry);
    lv_obj_move_background(advice_bg_);
    if (adv)
      ry += rows_.line;
    show(after_, rows_.show[s::TACK_AFTER]);
    lv_obj_align(after_, LV_ALIGN_TOP_LEFT, 0, ry);
    if (rows_.show[s::TACK_AFTER])
      ry += rows_.line;
    mark_shown_ = rows_.show[s::TACK_MARK];
    w_ = w;
    lv_obj_align(mark_, LV_ALIGN_TOP_LEFT, 0, ry);
    lv_obj_align(mark_bearing_, LV_ALIGN_TOP_RIGHT, 0, ry);
    advice_shown_ = adv;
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
    lv_obj_set_style_text_color(heading_, v_.live ? colors_.text : colors_.muted, LV_PART_MAIN);
    // "Tack now": the warn colour behind, the tile colour on it.
    const bool now = v_.tack_now && advice_shown_;
    show(advice_bg_, now);
    lv_obj_set_style_bg_color(advice_bg_, colors_.zone[static_cast<int>(esphelm::ZoneState::WARN)], LV_PART_MAIN);
    const lv_color_t ink = now ? colors_.tile : colors_.text;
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

std::unique_ptr<Widget> make_performance_widget(lv_obj_t *cell, const esphelm::Tile &tile, const WidgetEnv &env) {
  return std::make_unique<PerformanceWidget>(cell, tile, env);
}

std::unique_ptr<Widget> make_tack_widget(lv_obj_t *cell, const esphelm::Tile &tile, const WidgetEnv &env) {
  return std::make_unique<TackWidget>(cell, tile, env);
}

}  // namespace esphelm_runtime
}  // namespace esphome

#endif  // USE_ESPHELM_EXTRA_TILES

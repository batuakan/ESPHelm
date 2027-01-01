// The mono tank tile (ADR-0067). Shared helpers: mono_common.h; its values: tank_values.h.
#include "mono_common.h"

#include <algorithm>

#include "esphome/components/esphelm_runtime/tank_values.h"
#include "esphome/core/hal.h"

namespace esphome {
namespace esphelm_runtime {
namespace mono {

/**
 * The colour tank tile's layout in the ink: an outlined column filled solid from the bottom to the
 * level, rules above and below it, the level over it (in the page colour where it lies on the fill,
 * a second pair of labels the fill clips), the label above and the volume below. The level's zone
 * shows as the tile's frame, as on a value tile: warn a heavy frame, alarm inverted. Stale: "--"
 * and an empty column. No history popup on mono. Memory: 11 LVGL objects.
 */
class TankWidget : public Widget {
 public:
  TankWidget(lv_obj_t *cell, const esphelm::Tile &tile, const WidgetEnv &env)
      : id_(tile.id), fonts_(env.fonts), cell_(cell), frame_(cell, env.colors) {
    v_.init(tile, env, millis());
    label_ = label(cell, env.fonts.small, v_.label());
    lv_label_set_long_mode(label_, LV_LABEL_LONG_MODE_DOTS);
    lv_obj_set_style_text_align(label_, LV_TEXT_ALIGN_CENTER, LV_PART_MAIN);
    top_rule_ = box_(cell);
    bottom_rule_ = box_(cell);
    column_ = box_(cell);
    lv_obj_set_style_bg_opa(column_, LV_OPA_TRANSP, LV_PART_MAIN);
    lv_obj_set_style_outline_opa(column_, LV_OPA_COVER, LV_PART_MAIN);
    // The column's labels first, then the fill: the fill covers them where it is, and shows its own.
    number_ = centered_(column_, env.fonts.value, "--");
    unit_ = centered_(column_, env.fonts.small, v_.suffix);
    fill_ = box_(column_);
    number_on_ = centered_(fill_, env.fonts.value, "--");
    unit_on_ = centered_(fill_, env.fonts.small, v_.suffix);
    volume_ = label(cell, env.fonts.small, "");
    lv_obj_set_style_text_align(volume_, LV_TEXT_ALIGN_CENTER, LV_PART_MAIN);
    recolour_();
  }
  const std::string &id() const override { return id_; }
  void paths(std::vector<std::string> &out) const override { v_.paths(out); }

  void layout_done() override {
    // Inside the frame: the cell's padding already keeps the content clear of it.
    const int32_t w = lv_obj_get_content_width(cell_);
    const int32_t h = lv_obj_get_content_height(cell_);
    const lv_font_t *f;
    rows_ = tank_rows(fonts_, w, h, !v_.label().empty(), v_.volume_row(), f);
    for (lv_obj_t *l : {label_, volume_, unit_, unit_on_})
      lv_obj_set_style_text_font(l, f, LV_PART_MAIN);
    lv_obj_set_hidden(label_, !rows_.label);
    lv_obj_set_width(label_, w);
    lv_obj_set_pos(label_, 0, 0);
    // An outline, not a border: it doesn't move the fill inside the column.
    line_ = std::max<int32_t>(2, rows_.width / 40);
    const int32_t gap = 2 * line_ + 1;
    const int32_t top = rows_.top + gap + line_;
    col_h_ = std::max<int32_t>(0, rows_.height - 2 * (gap + line_));
    for (lv_obj_t *r : {top_rule_, bottom_rule_})
      lv_obj_set_size(r, rows_.width, line_);
    lv_obj_set_pos(top_rule_, rows_.left, rows_.top);
    lv_obj_set_pos(bottom_rule_, rows_.left, top + col_h_ + gap);
    const int32_t inset = line_;  // the column's outline is drawn outside it
    col_w_ = std::max<int32_t>(0, rows_.width - 2 * inset);
    lv_obj_set_size(column_, col_w_, col_h_);
    lv_obj_set_pos(column_, rows_.left + inset, top);
    lv_obj_set_style_outline_width(column_, line_, LV_PART_MAIN);
    lv_obj_set_width(fill_, col_w_);
    const int32_t unit_h = v_.suffix.empty() ? 0 : line_height(f);
    const lv_font_t *nf = fit_font(fonts_, "100", col_w_ * 80 / 100, std::max<int32_t>(8, col_h_ / 2 - unit_h));
    lv_obj_set_style_text_font(number_, nf, LV_PART_MAIN);
    lv_obj_set_style_text_font(number_on_, nf, LV_PART_MAIN);
    const int32_t nh = line_height(nf);
    number_y_ = (col_h_ - nh - unit_h) / 2;
    unit_y_ = number_y_ + nh - nh / 8;
    for (lv_obj_t *l : {number_, unit_, number_on_, unit_on_})
      lv_obj_set_width(l, col_w_);
    lv_obj_set_pos(number_, 0, number_y_);
    lv_obj_set_pos(unit_, 0, unit_y_);
    lv_obj_set_hidden(unit_, v_.suffix.empty());
    lv_obj_set_hidden(unit_on_, v_.suffix.empty());
    lv_obj_set_hidden(volume_, !rows_.volume);
    lv_obj_set_width(volume_, w);
    lv_obj_set_pos(volume_, 0, rows_.top + rows_.height);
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
  static lv_obj_t *box_(lv_obj_t *parent) {
    lv_obj_t *o = lv_obj_create(parent);
    lv_obj_remove_style_all(o);
    lv_obj_set_clickable(o, false);
    lv_obj_set_scrollable(o, false);
    lv_obj_set_style_bg_opa(o, LV_OPA_COVER, LV_PART_MAIN);
    return o;
  }
  static lv_obj_t *centered_(lv_obj_t *parent, const lv_font_t *font, const std::string &t) {
    lv_obj_t *l = label(parent, font, t);
    lv_obj_set_style_text_align(l, LV_TEXT_ALIGN_CENTER, LV_PART_MAIN);
    return l;
  }
  /// The parts that set their colour themselves, in the tile's ink and paper (they swap when the
  /// tile is inverted).
  void recolour_() {
    const lv_color_t ink = frame_.ink(), paper = frame_.paper();
    for (lv_obj_t *o : {top_rule_, bottom_rule_, fill_})
      lv_obj_set_style_bg_color(o, ink, LV_PART_MAIN);
    lv_obj_set_style_outline_color(column_, ink, LV_PART_MAIN);
    lv_obj_set_style_text_color(number_on_, paper, LV_PART_MAIN);
    lv_obj_set_style_text_color(unit_on_, paper, LV_PART_MAIN);
  }
  void draw_() {
    set_text(number_, shown_[0], v_.number);
    set_text(number_on_, shown_[1], v_.number);
    set_text(volume_, shown_[2], v_.volume);
    esphelm::ZoneState state = esphelm::ZoneState::NORMAL;
    const bool zoned = v_.zone(state);
    if (frame_.show(zoned, state))
      recolour_();
    const int32_t fh = static_cast<int32_t>(col_h_ * v_.fraction + 0.5);
    lv_obj_set_height(fill_, fh);
    lv_obj_set_pos(fill_, 0, col_h_ - fh);
    lv_obj_set_pos(number_on_, 0, number_y_ - (col_h_ - fh));
    lv_obj_set_pos(unit_on_, 0, unit_y_ - (col_h_ - fh));
  }

  std::string id_;
  Fonts fonts_;
  lv_obj_t *cell_;
  Frame frame_;
  TankValues v_;
  esphelm::tank::Rows rows_;
  lv_obj_t *label_, *top_rule_, *bottom_rule_, *column_, *fill_, *number_, *unit_, *number_on_, *unit_on_, *volume_;
  int32_t col_h_{0}, col_w_{0}, line_{2}, number_y_{0}, unit_y_{0};
  std::string shown_[3];
};

std::unique_ptr<Widget> make_tank(lv_obj_t *cell, const esphelm::Tile &tile, const WidgetEnv &env) {
  return std::make_unique<TankWidget>(cell, tile, env);
}

}  // namespace mono
}  // namespace esphelm_runtime
}  // namespace esphome

// The tank tile (ADR-0067). Shared helpers: widget_common.h; its values: tank_values.h.
#include "widget_common.h"

#include <algorithm>

#include "esphome/components/esphelm_runtime/tank_values.h"
#include "esphome/core/hal.h"

namespace esphome {
namespace esphelm_runtime {

/**
 * A column filled from the bottom to the tank's level in the fluid's colour (the zone's when warn
 * or alarm), thin rules above and below it in the same colour, the level large over it with its
 * unit under the number, the label above and the volume below. The text over the fill is a second
 * pair of labels inside the fill, which clips them, in black or white for the fill. The rows share
 * the height as esphelm::tank::rows() says (tankRows() in the editor). Value changes only resize
 * the fill and set texts. Memory: 11 LVGL objects.
 */
class TankWidget : public Widget {
 public:
  TankWidget(lv_obj_t *cell, const esphelm::Tile &tile, const WidgetEnv &env)
      : id_(tile.id), colors_(env.colors), fonts_(env.fonts), cell_(cell), night_(env.night), color_(tile.color) {
    v_.init(tile, env, millis());
    const Colors &c = colors_;
    label_ = make_label(cell, env.fonts.small, c.muted, v_.label());
    lv_label_set_long_mode(label_, LV_LABEL_LONG_MODE_DOTS);
    lv_obj_set_style_text_align(label_, LV_TEXT_ALIGN_CENTER, LV_PART_MAIN);
    top_rule_ = make_box_(cell);
    bottom_rule_ = make_box_(cell);
    column_ = make_box_(cell);
    lv_obj_set_style_bg_color(column_, c.background, LV_PART_MAIN);
    // The column's labels first, then the fill: the fill covers them where it is, and shows its own.
    number_ = make_centered_(column_, env.fonts.value, c.text, "--");
    unit_ = make_centered_(column_, env.fonts.small, c.text, v_.suffix);
    fill_ = make_box_(column_);
    number_on_ = make_centered_(fill_, env.fonts.value, c.text, "--");
    unit_on_ = make_centered_(fill_, env.fonts.small, c.text, v_.suffix);
    volume_ = make_label(cell, env.fonts.small, c.text, "");
    lv_obj_set_style_text_align(volume_, LV_TEXT_ALIGN_CENTER, LV_PART_MAIN);
    if (env.has_history && env.open_history && env.has_history(tile.id)) {
      // Tap for the level's history (ADR-0018), as on a value tile.
      open_history_ = env.open_history;
      mark_ = make_history_mark(cell, env.colors);
      lv_obj_set_clickable(cell, true);
      lv_obj_add_event_cb(
          cell, [](lv_event_t *e) { static_cast<TankWidget *>(lv_event_get_user_data(e))->tap(""); },
          LV_EVENT_CLICKED, this);
    } else {
      lv_obj_set_clickable(cell, false);
    }
  }
  const std::string &id() const override { return id_; }
  void paths(std::vector<std::string> &out) const override { v_.paths(out); }
  void tap(const std::string &part) override {
    if (open_history_)
      open_history_(id_);
  }

  void layout_done() override {
    const int32_t w = lv_obj_get_content_width(cell_);
    const int32_t h = lv_obj_get_content_height(cell_);
    const lv_font_t *f;
    rows_ = tank_rows(fonts_, w, h, !v_.label().empty(), v_.volume_row(), f);
    for (lv_obj_t *l : {label_, volume_, unit_, unit_on_})
      lv_obj_set_style_text_font(l, f, LV_PART_MAIN);
    lv_obj_set_hidden(label_, !rows_.label);
    // Centred, clear of the history mark in the top right corner.
    const int32_t mark_w = mark_ != nullptr ? MARK_W : 0;
    lv_obj_set_width(label_, std::max<int32_t>(0, w - 2 * mark_w));
    lv_obj_set_pos(label_, mark_w, 0);
    // Rules above and below the column, a little wider than it.
    rule_ = std::max<int32_t>(2, rows_.width / 40);
    const int32_t gap = rule_ + 1;
    const int32_t top = rows_.top + gap + rule_;
    col_h_ = std::max<int32_t>(0, rows_.height - 2 * (gap + rule_));
    for (lv_obj_t *r : {top_rule_, bottom_rule_})
      lv_obj_set_size(r, rows_.width, rule_);
    lv_obj_set_pos(top_rule_, rows_.left, rows_.top);
    lv_obj_set_pos(bottom_rule_, rows_.left, top + col_h_ + gap);
    lv_obj_set_size(column_, rows_.width, col_h_);
    lv_obj_set_pos(column_, rows_.left, top);
    lv_obj_set_style_radius(column_, std::max<int32_t>(2, rule_), LV_PART_MAIN);
    lv_obj_set_width(fill_, rows_.width);
    // The level: the largest font that fits "100" in most of the column's width and under half its
    // height, the unit under it in the rows' font, the pair centred in the column.
    const int32_t unit_h = v_.suffix.empty() ? 0 : line_height(f);
    const lv_font_t *nf = fit_font(fonts_, "100", rows_.width * 80 / 100, std::max<int32_t>(8, col_h_ / 2 - unit_h));
    lv_obj_set_style_text_font(number_, nf, LV_PART_MAIN);
    lv_obj_set_style_text_font(number_on_, nf, LV_PART_MAIN);
    const int32_t nh = line_height(nf);
    number_y_ = (col_h_ - nh - unit_h) / 2;
    unit_y_ = number_y_ + nh - nh / 8;
    for (lv_obj_t *l : {number_, unit_, number_on_, unit_on_})
      lv_obj_set_width(l, rows_.width);
    lv_obj_set_pos(number_, 0, number_y_);
    lv_obj_set_pos(unit_, 0, unit_y_);
    lv_obj_set_hidden(unit_, v_.suffix.empty());
    lv_obj_set_hidden(unit_on_, v_.suffix.empty());
    lv_obj_set_hidden(volume_, !rows_.volume);
    lv_obj_set_width(volume_, w);
    lv_obj_set_pos(volume_, 0, rows_.top + rows_.height);
    if (mark_ != nullptr)
      lv_obj_align(mark_, LV_ALIGN_TOP_RIGHT, 0, 0);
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
  static lv_obj_t *make_box_(lv_obj_t *parent) {
    lv_obj_t *o = lv_obj_create(parent);
    lv_obj_remove_style_all(o);
    lv_obj_set_clickable(o, false);
    lv_obj_set_scrollable(o, false);
    lv_obj_set_style_bg_opa(o, LV_OPA_COVER, LV_PART_MAIN);
    return o;
  }
  static lv_obj_t *make_centered_(lv_obj_t *parent, const lv_font_t *font, lv_color_t color, const std::string &t) {
    lv_obj_t *l = make_label(parent, font, color, t);
    lv_obj_set_style_text_align(l, LV_TEXT_ALIGN_CENTER, LV_PART_MAIN);
    return l;
  }

  /// The fill's colour: the zone's when warn or worse; else the tile's colour or the fluid's (the
  /// text red at night); muted while stale.
  lv_color_t fill_color_(esphelm::ZoneState &state) const {
    state = esphelm::ZoneState::NORMAL;
    if (!v_.live)
      return colors_.muted;
    v_.zone(state);
    if (state != esphelm::ZoneState::NORMAL)
      return colors_.zone[static_cast<int>(state)];
    if (night_)
      return colors_.text;
    if (color_ != esphelm::ValueColor::NONE)
      return colors_.palette[static_cast<int>(color_)];
    return lv_color_hex(esphelm::tank::color(v_.fluid));
  }

  void draw_() {
    set_text(number_, shown_[0], v_.number);
    set_text(number_on_, shown_[1], v_.number);
    set_text(volume_, shown_[2], v_.volume);
    esphelm::ZoneState state;
    const lv_color_t fill = fill_color_(state);
    lv_obj_set_style_bg_color(fill_, fill, LV_PART_MAIN);
    lv_obj_set_style_bg_color(top_rule_, fill, LV_PART_MAIN);
    lv_obj_set_style_bg_color(bottom_rule_, fill, LV_PART_MAIN);
    // Warn and alarm also frame the column, so a low fuel tank reads as more than a shade of orange.
    const bool framed = state != esphelm::ZoneState::NORMAL;
    // An outline, not a border: it doesn't move the fill inside the column.
    lv_obj_set_style_outline_width(column_, framed ? rule_ : 0, LV_PART_MAIN);
    lv_obj_set_style_outline_color(column_, fill, LV_PART_MAIN);
    lv_obj_set_style_outline_opa(column_, LV_OPA_COVER, LV_PART_MAIN);
    const int32_t fh = static_cast<int32_t>(col_h_ * v_.fraction + 0.5);
    lv_obj_set_height(fill_, fh);
    lv_obj_set_pos(fill_, 0, col_h_ - fh);
    // The labels inside the fill sit where the column's do, so the text changes colour at the edge.
    lv_obj_set_pos(number_on_, 0, number_y_ - (col_h_ - fh));
    lv_obj_set_pos(unit_on_, 0, unit_y_ - (col_h_ - fh));
    const lv_color_t text = v_.live ? colors_.text : colors_.muted;
    // Black on the fill at night: white would cost night vision.
    const lv_color_t on =
        night_ || esphelm::tank::black_on(lv_color_to_u32(fill) & 0xFFFFFF) ? lv_color_black() : lv_color_white();
    lv_obj_set_style_text_color(number_, text, LV_PART_MAIN);
    lv_obj_set_style_text_color(unit_, text, LV_PART_MAIN);
    lv_obj_set_style_text_color(number_on_, on, LV_PART_MAIN);
    lv_obj_set_style_text_color(unit_on_, on, LV_PART_MAIN);
    lv_obj_set_style_text_color(volume_, text, LV_PART_MAIN);
  }

  std::string id_;
  Colors colors_;
  Fonts fonts_;
  lv_obj_t *cell_;
  bool night_;
  esphelm::ValueColor color_;
  TankValues v_;
  esphelm::tank::Rows rows_;
  lv_obj_t *label_, *top_rule_, *bottom_rule_, *column_, *fill_, *number_, *unit_, *number_on_, *unit_on_, *volume_;
  lv_obj_t *mark_{nullptr};
  int32_t col_h_{0}, rule_{2}, number_y_{0}, unit_y_{0};
  /// The history mark's width (20 px) and a gap.
  static constexpr int32_t MARK_W = 24;
  std::function<void(const std::string &)> open_history_;
  std::string shown_[3];
};

std::unique_ptr<Widget> make_tank_widget(lv_obj_t *cell, const esphelm::Tile &tile, const WidgetEnv &env) {
  return std::make_unique<TankWidget>(cell, tile, env);
}

}  // namespace esphelm_runtime
}  // namespace esphome

// The weather tile (ADR-0054). Shared helpers: widget_common.h; text and rows: esphelm_weather.h;
// icons: esphelm_weather_shapes.h, filled by esphelm_icon_raster.h.
#include "widget_common.h"

#include <algorithm>

#include "esphome/components/esphelm_runtime/esphelm_icon_raster.h"
#include "esphome/components/esphelm_runtime/esphelm_sizes.h"
#include "esphome/components/esphelm_runtime/esphelm_weather.h"
#include "esphome/core/hal.h"
#include "src/misc/cache/instance/lv_image_cache.h"

namespace esphome {
namespace esphelm_runtime {

namespace ew = esphelm::weather;
namespace ws = esphelm::weather_shapes;

/**
 * The conditions as an icon beside the temperature, and under them text rows: the description,
 * today's low and high, the wind and up to three details. Rows are dropped (details from the last,
 * low and high, the description, the wind) while the icon and temperature would get less than
 * their share of the height (esphelm::weather::rows(), weatherRows() in the editor). The icon is
 * filled into an A8 mask once per icon and size, drawn in the theme's text colour. Value changes
 * only set texts. Memory: 7 LVGL objects plus 2 per detail row, and the icon's mask (side^2 bytes).
 */
class WeatherWidget : public Widget {
 public:
  WeatherWidget(lv_obj_t *cell, const esphelm::Tile &tile, const WidgetEnv &env)
      : id_(tile.id), cfg_(tile.weather), colors_(env.colors), fonts_(env.fonts), cell_(cell) {
    const uint32_t now = millis();
    uint32_t longest = 0;
    auto bind = [&](Binding &b, bool on, const esphelm::DataItem &item) {
      if (!on)
        return;
      bound_[bound_n_++] = &b;
      b.item = item;
      b.stale_ms = stale_ms(item, env);
      b.last_value_ms = now;
      longest = std::max(longest, b.stale_ms);
    };
    bind(temp_, cfg_->has_temperature, cfg_->temperature);
    bind(low_, cfg_->has_low, cfg_->low);
    bind(high_, cfg_->has_high, cfg_->high);
    bind(wind_, cfg_->has_wind, cfg_->wind);
    bind(gust_, cfg_->has_gust, cfg_->gust);
    for (size_t i = 0; i < cfg_->details.size(); i++)
      bind(details_[i], true, cfg_->details[i]);
    // Text paths come with the numbers (an hourly forecast): stale after the longest of theirs.
    text_stale_ms_ = longest > 0 ? longest : env.default_stale_ms;
    condition_ms_ = description_ms_ = direction_ms_ = now;

    caption_ = make_label(cell, env.fonts.small, colors_.muted, tile.data.label);
    lv_label_set_long_mode(caption_, LV_LABEL_LONG_MODE_DOTS);
    icon_ = lv_obj_create(cell);
    lv_obj_remove_style_all(icon_);
    lv_obj_remove_flag(icon_, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_add_event_cb(
        icon_, [](lv_event_t *e) { static_cast<WeatherWidget *>(lv_event_get_user_data(e))->draw_icon_(e); },
        LV_EVENT_DRAW_MAIN, this);
    temp_label_ = make_label(cell, env.fonts.value, colors_.text, "--");
    desc_label_ = make_label(cell, env.fonts.small, colors_.text, "");
    low_high_label_ = make_label(cell, env.fonts.small, colors_.text, "");
    wind_label_ = make_label(cell, env.fonts.small, colors_.text, "");
    for (size_t i = 0; i < cfg_->details.size(); i++) {
      detail_caption_[i] = make_label(cell, env.fonts.small, colors_.muted, cfg_->details[i].label);
      detail_value_[i] = make_label(cell, env.fonts.small, colors_.text, "--");
    }
    for (lv_obj_t *l : {desc_label_, low_high_label_, wind_label_})
      lv_label_set_long_mode(l, LV_LABEL_LONG_MODE_DOTS);
    lv_obj_remove_flag(cell, LV_OBJ_FLAG_CLICKABLE);
  }
  ~WeatherWidget() override { drop_mask_(); }

  const std::string &id() const override { return id_; }

  void paths(std::vector<std::string> &out) const override {
    for (const std::string *p : {&cfg_->condition_path, &cfg_->description_path, &cfg_->wind_direction_path}) {
      if (!p->empty())
        out.push_back(*p);
    }
    const Binding *items[] = {&temp_, &low_, &high_, &wind_, &gust_};
    const bool on[] = {cfg_->has_temperature, cfg_->has_low, cfg_->has_high, cfg_->has_wind, cfg_->has_gust};
    for (int i = 0; i < 5; i++) {
      if (on[i])
        out.push_back(items[i]->item.path);
    }
    for (const esphelm::DataItem &d : cfg_->details)
      out.push_back(d.path);
  }

  void layout_done() override {
    const int32_t w = lv_obj_get_content_width(cell_);
    const int32_t h = lv_obj_get_content_height(cell_);
    const int32_t small_h = line_height(fonts_.small);
    const int32_t line = small_h + 2;
    const int32_t gap = 6;
    const bool caption = lv_label_get_text(caption_)[0] != '\0';
    const int32_t header = caption ? line : 0;

    // The rows the tile has, in priority order; keep as many as leave the icon and temperature room.
    lv_obj_t *rows[3 + esphelm::WeatherConfig::MAX_DETAILS];
    int n = 0;
    if (cfg_->has_wind)
      rows[n++] = wind_label_;
    if (!cfg_->description_path.empty())
      rows[n++] = desc_label_;
    if (cfg_->has_low || cfg_->has_high)
      rows[n++] = low_high_label_;
    for (size_t i = 0; i < cfg_->details.size(); i++)
      rows[n++] = detail_value_[i];
    const int kept = ew::rows(h, line, header, n);
    for (lv_obj_t *l : {wind_label_, desc_label_, low_high_label_})
      lv_obj_add_flag(l, LV_OBJ_FLAG_HIDDEN);
    for (size_t i = 0; i < cfg_->details.size(); i++) {
      lv_obj_add_flag(detail_value_[i], LV_OBJ_FLAG_HIDDEN);
      lv_obj_add_flag(detail_caption_[i], LV_OBJ_FLAG_HIDDEN);
    }
    for (int i = 0; i < kept; i++)
      lv_obj_remove_flag(rows[i], LV_OBJ_FLAG_HIDDEN);

    if (caption) {
      lv_obj_set_size(caption_, w, small_h);
      lv_obj_align(caption_, LV_ALIGN_TOP_LEFT, 0, 0);
      lv_obj_remove_flag(caption_, LV_OBJ_FLAG_HIDDEN);
    } else {
      lv_obj_add_flag(caption_, LV_OBJ_FLAG_HIDDEN);
    }

    // The icon and the temperature share the band between the caption and the rows.
    const int32_t main_h = std::max<int32_t>(0, h - header - kept * line);
    const bool has_icon = !cfg_->condition_path.empty();
    int32_t side = 0;
    if (has_icon) {
      const int32_t max_w = cfg_->has_temperature ? w * esphelm::sizes::WEATHER_ICON_PERCENT / 100 : w;
      side = std::max<int32_t>(0, std::min(main_h, max_w));
      lv_obj_set_size(icon_, side, side);
      lv_obj_align(icon_, cfg_->has_temperature ? LV_ALIGN_TOP_LEFT : LV_ALIGN_TOP_MID, 0,
                   header + (main_h - side) / 2);
      lv_obj_remove_flag(icon_, LV_OBJ_FLAG_HIDDEN);
    } else {
      lv_obj_add_flag(icon_, LV_OBJ_FLAG_HIDDEN);
    }
    if (side != mask_side_)
      drop_mask_();
    side_ = side;
    if (cfg_->has_temperature) {
      const int32_t tw = std::max<int32_t>(0, w - (has_icon ? side + gap : 0));
      const std::string sample = value_sample(cfg_->temperature.decimals) + unit_suffix_(cfg_->temperature);
      const lv_font_t *font = fit_font(fonts_, sample.c_str(), tw, main_h);
      lv_obj_set_style_text_font(temp_label_, font, LV_PART_MAIN);
      lv_obj_set_size(temp_label_, tw, line_height(font));
      lv_obj_set_style_text_align(temp_label_, LV_TEXT_ALIGN_CENTER, LV_PART_MAIN);
      lv_label_set_long_mode(temp_label_, LV_LABEL_LONG_MODE_CLIP);
      lv_obj_align(temp_label_, LV_ALIGN_TOP_RIGHT, 0, header + (main_h - line_height(font)) / 2);
      lv_obj_remove_flag(temp_label_, LV_OBJ_FLAG_HIDDEN);
    } else {
      lv_obj_add_flag(temp_label_, LV_OBJ_FLAG_HIDDEN);
    }

    // The rows under it, in reading order: description, low and high, wind, details.
    int32_t y = header + main_h;
    auto place = [&](lv_obj_t *l, lv_text_align_t align) {
      if (lv_obj_has_flag(l, LV_OBJ_FLAG_HIDDEN))
        return;
      lv_obj_set_size(l, w, small_h);
      lv_obj_set_style_text_align(l, align, LV_PART_MAIN);
      lv_obj_align(l, LV_ALIGN_TOP_LEFT, 0, y);
      y += line;
    };
    place(desc_label_, LV_TEXT_ALIGN_CENTER);
    place(low_high_label_, LV_TEXT_ALIGN_CENTER);
    place(wind_label_, LV_TEXT_ALIGN_CENTER);
    for (size_t i = 0; i < cfg_->details.size(); i++) {
      if (lv_obj_has_flag(detail_value_[i], LV_OBJ_FLAG_HIDDEN))
        continue;
      lv_obj_remove_flag(detail_caption_[i], LV_OBJ_FLAG_HIDDEN);
      lv_obj_set_size(detail_caption_[i], w / 2, small_h);
      lv_obj_align(detail_caption_[i], LV_ALIGN_TOP_LEFT, 0, y);
      place(detail_value_[i], LV_TEXT_ALIGN_RIGHT);
    }
    dirty_ = true;
  }

  void on_value(const std::string &path, ArduinoJson::JsonVariantConst v, uint32_t now) override {
    if (!cfg_->condition_path.empty() && path == cfg_->condition_path) {
      icon_value_ = v.is<const char *>() ? ew::icon_from_text(v.as<const char *>())
                    : (v.is<double>() || v.is<long>()) ? ew::icon_from_number(v.as<double>())
                                                        : ws::NONE;
      condition_ms_ = now;
      condition_known_ = true;
      dirty_ = true;
    }
    if (!cfg_->description_path.empty() && path == cfg_->description_path) {
      description_ = ew::description(v.is<const char *>() ? v.as<const char *>() : nullptr);
      description_ms_ = now;
      dirty_ = true;
    }
    if (!cfg_->wind_direction_path.empty() && path == cfg_->wind_direction_path) {
      point_ = v.is<double>() || v.is<long>() ? ew::compass_point(v.as<double>()) : "";
      direction_ms_ = now;
      dirty_ = true;
    }
    for (int i = 0; i < bound_n_; i++) {
      if (path == bound_[i]->item.path)
        bound_[i]->set(v, now);
    }
  }

  void tick(uint32_t now) override {
    bool stale;
    for (int i = 0; i < bound_n_; i++) {
      if (bound_[i]->due(now, stale))
        dirty_ = true;
    }
    // A redraw when the text paths go stale: the icon is muted, the description and direction go.
    const uint32_t last_text = std::max(condition_ms_, std::max(description_ms_, direction_ms_));
    const bool text_stale = now - last_text > text_stale_ms_;
    if (text_stale != text_stale_) {
      text_stale_ = text_stale;
      dirty_ = true;
    }
    if (!dirty_ || now - last_draw_ms_ < DRAW_INTERVAL_MS)
      return;
    dirty_ = false;
    last_draw_ms_ = now;
    redraw_(now);
  }

 protected:
  static std::string unit_suffix_(const esphelm::DataItem &item) {
    return item.unit != nullptr && item.unit->label[0] != '\0' ? std::string(" ") + item.unit->label
                                                               : std::string();
  }
  static bool fresh_(const Binding &b, uint32_t now) {
    return b.text != "--" && now - b.last_value_ms <= b.stale_ms;
  }
  /// A value's number for a row: "" when never received, "--" when stale.
  static std::string number_(const Binding &b, uint32_t now) {
    if (b.text == "--")
      return "";
    return now - b.last_value_ms <= b.stale_ms ? b.text : "--";
  }

  void redraw_(uint32_t now) {
    if (cfg_->has_temperature) {
      const bool fresh = fresh_(temp_, now);
      set_text(temp_label_, temp_shown_, fresh ? temp_.text + unit_suffix_(cfg_->temperature) : std::string("--"));
      lv_obj_set_style_text_color(temp_label_, fresh ? colors_.text : colors_.muted, LV_PART_MAIN);
    }
    const bool desc_fresh = now - description_ms_ <= text_stale_ms_;
    set_text(desc_label_, desc_shown_, desc_fresh ? description_ : std::string());

    const char *temp_unit = cfg_->has_low && cfg_->low.unit != nullptr     ? cfg_->low.unit->label
                            : cfg_->has_high && cfg_->high.unit != nullptr ? cfg_->high.unit->label
                                                                           : "";
    set_text(low_high_label_, low_high_shown_, ew::low_high(number_(low_, now), number_(high_, now), temp_unit));
    const bool range_stale = (cfg_->has_low && !fresh_(low_, now)) || (cfg_->has_high && !fresh_(high_, now));
    lv_obj_set_style_text_color(low_high_label_, range_stale ? colors_.muted : colors_.text, LV_PART_MAIN);

    if (cfg_->has_wind) {
      const bool dir_fresh = now - direction_ms_ <= text_stale_ms_;
      const std::string speed = number_(wind_, now);
      set_text(wind_label_, wind_shown_,
               ew::wind(speed.empty() ? std::string("--") : speed,
                        cfg_->wind.unit != nullptr ? cfg_->wind.unit->label : "", dir_fresh ? point_.c_str() : "",
                        cfg_->has_gust && fresh_(gust_, now) ? gust_.text : std::string()));
      lv_obj_set_style_text_color(wind_label_, fresh_(wind_, now) ? colors_.text : colors_.muted, LV_PART_MAIN);
    }
    for (size_t i = 0; i < cfg_->details.size(); i++) {
      const Binding &b = details_[i];
      const bool fresh = fresh_(b, now);
      set_text(detail_value_[i], detail_shown_[i], fresh ? b.text + unit_suffix_(b.item) : std::string("--"));
      lv_obj_set_style_text_color(detail_value_[i], fresh ? colors_.text : colors_.muted, LV_PART_MAIN);
    }

    // The icon: filled again only when it or its size changes.
    const ws::WeatherIcon icon = condition_known_ ? icon_value_ : ws::NONE;
    if (icon != mask_icon_ || side_ != mask_side_)
      fill_mask_(icon);
    lv_obj_invalidate(icon_);
  }

  void fill_mask_(ws::WeatherIcon icon) {
    drop_mask_();
    mask_icon_ = icon;
    if (icon == ws::NONE || side_ <= 0)
      return;
    esphelm::icon::rasterize(ws::ICONS[static_cast<int>(icon)], side_, mask_);
    mask_side_ = side_;
    dsc_.header.magic = LV_IMAGE_HEADER_MAGIC;
    dsc_.header.cf = LV_COLOR_FORMAT_A8;
    dsc_.header.w = side_;
    dsc_.header.h = side_;
    dsc_.header.stride = side_;
    dsc_.data_size = mask_.size();
    dsc_.data = mask_.data();
  }

  void drop_mask_() {
    if (mask_side_ != 0)
      lv_image_cache_drop(&dsc_);
    mask_.clear();
    mask_.shrink_to_fit();
    mask_side_ = 0;
    mask_icon_ = ws::NONE;
    dsc_ = lv_image_dsc_t{};
  }

  void draw_icon_(lv_event_t *e) {
    if (mask_side_ == 0)
      return;
    lv_layer_t *layer = lv_event_get_layer(e);
    lv_area_t a;
    lv_obj_get_coords(icon_, &a);
    lv_draw_image_dsc_t img;
    lv_draw_image_dsc_init(&img);
    img.src = &dsc_;
    img.recolor = text_stale_ ? colors_.muted : colors_.text;  // an A8 image is drawn in this colour
    img.recolor_opa = LV_OPA_COVER;
    lv_area_t box{a.x1, a.y1, a.x1 + mask_side_ - 1, a.y1 + mask_side_ - 1};
    lv_draw_image(layer, &img, &box);
  }

  std::string id_;
  std::shared_ptr<const esphelm::WeatherConfig> cfg_;
  Colors colors_;
  Fonts fonts_;
  lv_obj_t *cell_;

  Binding temp_, low_, high_, wind_, gust_;
  Binding details_[esphelm::WeatherConfig::MAX_DETAILS];
  Binding *bound_[5 + esphelm::WeatherConfig::MAX_DETAILS]{};  // the values the tile has
  int bound_n_{0};
  uint32_t text_stale_ms_{0}, condition_ms_{0}, description_ms_{0}, direction_ms_{0};
  bool condition_known_{false}, text_stale_{false};
  ws::WeatherIcon icon_value_{ws::NONE};
  std::string description_, point_;

  lv_obj_t *caption_, *icon_, *temp_label_, *desc_label_, *low_high_label_, *wind_label_;
  lv_obj_t *detail_caption_[esphelm::WeatherConfig::MAX_DETAILS]{};
  lv_obj_t *detail_value_[esphelm::WeatherConfig::MAX_DETAILS]{};
  std::string temp_shown_{"--"}, desc_shown_, low_high_shown_, wind_shown_;
  std::string detail_shown_[esphelm::WeatherConfig::MAX_DETAILS]{"--", "--", "--"};

  int32_t side_{0}, mask_side_{0};
  ws::WeatherIcon mask_icon_{ws::NONE};
  std::vector<uint8_t> mask_;
  lv_image_dsc_t dsc_{};
  bool dirty_{true};
  uint32_t last_draw_ms_{0};
};

std::unique_ptr<Widget> make_weather_widget(lv_obj_t *cell, const esphelm::Tile &tile, const WidgetEnv &env) {
  return std::make_unique<WeatherWidget>(cell, tile, env);
}

}  // namespace esphelm_runtime
}  // namespace esphome

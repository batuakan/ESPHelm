// The switch tile: a toggle with a caption, or the whole tile as a button with a status LED
// (ADR-0065). Shared helpers: widget_common.h.
#include "widget_common.h"

#include <algorithm>

#include "../esphelm_runtime/esphelm_sizes.h"
#include "../esphelm_runtime/esphelm_switch.h"

#include "esphome/core/hal.h"
#include "esphome/core/log.h"

namespace esphome {
namespace esphelm_runtime {

static const char *const TAG = "esphelm.widget";

class SwitchWidget : public Widget {
 public:
  SwitchWidget(lv_obj_t *cell, const esphelm::Tile &tile, const WidgetEnv &env)
      : id_(tile.id), path_(tile.data.path), colors_(env.colors), put_(env.put), cell_(cell) {
    caption_ = make_label(cell, env.fonts.small, env.colors.muted, tile.data.label);
    lv_label_set_long_mode(caption_, LV_LABEL_LONG_MODE_DOTS);
    sw_ = lv_switch_create(cell);
    lv_obj_set_style_bg_color(sw_, env.colors.background, LV_PART_MAIN);
    lv_obj_set_style_bg_color(sw_, env.colors.accent, static_cast<lv_style_selector_t>(LV_PART_INDICATOR) | LV_STATE_CHECKED);
    // Theme-coloured knob (LVGL's default is white: invisible on a day track, glaring at night).
    lv_obj_set_style_bg_color(sw_, env.colors.text, LV_PART_KNOB);
    lv_obj_set_style_bg_color(sw_, env.colors.tile, static_cast<lv_style_selector_t>(LV_PART_KNOB) | LV_STATE_CHECKED);
    lv_obj_add_event_cb(
        sw_, [](lv_event_t *e) { static_cast<SwitchWidget *>(lv_event_get_user_data(e))->toggled_(); },
        LV_EVENT_VALUE_CHANGED, this);
    state_ = make_label(cell, env.fonts.small, env.colors.muted, "--");
  }
  const std::string &id() const override { return id_; }
  void paths(std::vector<std::string> &out) const override { out.push_back(path_); }
  void layout_done() override {
    // The track is twice as wide as high. Three arrangements; the one with the largest track wins:
    //  - stacked: caption above, state below, the track between them (squarish cells)
    //  - side: caption and state on the left, the track on the right (wide, short cells)
    //  - split: caption across the top, state and track below it (narrow, short cells)
    const int32_t w = lv_obj_get_content_width(cell_);
    const int32_t h = lv_obj_get_content_height(cell_);
    const int32_t line = lv_font_get_line_height(lv_obj_get_style_text_font(caption_, LV_PART_MAIN));
    const int32_t stacked = std::min(w * 7 / 20, h - 2 * line - 8);
    const int32_t side = std::min(h * 8 / 10, (w - 4 * line - 8) / 2);  // leaves the text 4 lines' width
    const int32_t split = std::min(h - line - 6, (w - 2 * line - 8) / 2);
    lv_obj_set_height(caption_, line);  // one line, cut with dots
    if (side > stacked * 5 / 4 && side >= split) {
      const int32_t t = std::max<int32_t>(8, side);
      lv_obj_set_size(sw_, t * 2, t);
      lv_obj_align(sw_, LV_ALIGN_RIGHT_MID, 0, 0);
      lv_obj_set_width(caption_, std::max<int32_t>(0, w - t * 2 - 8));
      lv_obj_align(caption_, LV_ALIGN_LEFT_MID, 0, -(line / 2 + 2));
      lv_obj_align(state_, LV_ALIGN_LEFT_MID, 0, line / 2 + 2);
    } else if (split > stacked * 5 / 4) {
      const int32_t t = std::max<int32_t>(8, split);
      lv_obj_set_size(sw_, t * 2, t);
      lv_obj_align(sw_, LV_ALIGN_BOTTOM_RIGHT, 0, 0);
      lv_obj_set_width(caption_, w);
      lv_obj_align(caption_, LV_ALIGN_TOP_LEFT, 0, 0);
      lv_obj_align(state_, LV_ALIGN_BOTTOM_LEFT, 0, -(t - line) / 2);
    } else {
      const int32_t t = std::max<int32_t>(8, stacked);
      lv_obj_set_size(sw_, t * 2, t);
      lv_obj_align(sw_, LV_ALIGN_CENTER, 0, 0);
      lv_obj_set_width(caption_, w);
      lv_obj_align(caption_, LV_ALIGN_TOP_LEFT, 0, 0);
      lv_obj_align(state_, LV_ALIGN_BOTTOM_RIGHT, 0, 0);
    }
  }
  void on_value(const std::string &path, ArduinoJson::JsonVariantConst v, uint32_t now) override {
    if (path != path_ || !v.is<bool>())
      return;
    known_ = true;
    on_ = v.as<bool>();
    pending_ = false;
    dirty_ = true;
  }
  void tick(uint32_t now) override {
    if (pending_ && now - pending_since_ >= PUT_CONFIRM_MS) {
      // No confirmation: show the last known state and flag the failure.
      pending_ = false;
      failed_ = true;
      dirty_ = true;
      ESP_LOGW(TAG, "No confirmation for PUT %s", path_.c_str());
    }
    if (!dirty_)
      return;
    dirty_ = false;
    const bool shown_on = pending_ ? pending_value_ : on_;
    if (lv_obj_has_state(sw_, LV_STATE_CHECKED) != shown_on) {
      if (shown_on)
        lv_obj_add_state(sw_, LV_STATE_CHECKED);
      else
        lv_obj_remove_state(sw_, LV_STATE_CHECKED);
    }
    std::string text = !known_ && !pending_ ? "--" : pending_ ? "..." : (on_ ? "on" : "off");
    if (failed_ && !pending_)
      text += " !";
    lv_label_set_text(state_, text.c_str());
  }
  void tap(const std::string &) override {
    // Same as a touch: flip the switch, which fires LV_EVENT_VALUE_CHANGED.
    if (lv_obj_has_state(sw_, LV_STATE_CHECKED))
      lv_obj_remove_state(sw_, LV_STATE_CHECKED);
    else
      lv_obj_add_state(sw_, LV_STATE_CHECKED);
    lv_obj_send_event(sw_, LV_EVENT_VALUE_CHANGED, nullptr);
  }

 protected:
  void toggled_() {
    pending_value_ = lv_obj_has_state(sw_, LV_STATE_CHECKED);
    pending_ = true;
    pending_since_ = millis();
    failed_ = false;
    dirty_ = true;
    ESP_LOGI(TAG, "PUT %s = %s", path_.c_str(), pending_value_ ? "true" : "false");
    if (put_)
      put_(path_, pending_value_);
  }

  std::string id_;
  std::string path_;
  Colors colors_;
  std::function<void(const std::string &, const PutValue &)> put_;
  lv_obj_t *cell_;
  lv_obj_t *caption_;
  lv_obj_t *sw_;
  lv_obj_t *state_;
  bool known_{false}, on_{false}, pending_{false}, pending_value_{false}, failed_{false}, dirty_{true};
  uint32_t pending_since_{0};
};

/// The whole tile is the button (ADR-0065): its text on it, wrapped onto up to
/// SWITCH_BUTTON_MAX_LINES lines in the largest font that fits, and a status LED top right (green
/// on, dark off, amber blinking while a tap waits, red when it wasn't confirmed, a ring when the
/// state is unknown or the display offline). A tap sends the PUT as the toggle does. Memory: four
/// LVGL objects (the cell, the label, the LED, the "!") and the text; nothing allocated per value.
class SwitchButtonWidget : public Widget {
 public:
  SwitchButtonWidget(lv_obj_t *cell, const esphelm::Tile &tile, const WidgetEnv &env)
      : id_(tile.id),
        path_(tile.data.path),
        text_(esphelm::switch_button::text(tile.data.label, tile.data.path)),
        fonts_(env.fonts),
        colors_(env.colors),
        put_(env.put),
        can_put_(env.can_put),
        cell_(cell) {
    lv_obj_set_clickable(cell, true);
    // Pressed: the tile darkens (lightens at night and in the dark theme) under the finger.
    lv_obj_set_style_bg_color(cell, lv_color_mix(colors_.text, colors_.tile, 40),
                              static_cast<lv_style_selector_t>(LV_PART_MAIN) | LV_STATE_PRESSED);
    lv_obj_add_event_cb(
        cell, [](lv_event_t *e) { static_cast<SwitchButtonWidget *>(lv_event_get_user_data(e))->pressed_(); },
        LV_EVENT_CLICKED, this);
    label_ = make_label(cell, env.fonts.label, colors_.text, text_.c_str());
    lv_obj_set_style_text_align(label_, LV_TEXT_ALIGN_CENTER, LV_PART_MAIN);
    led_ = lv_obj_create(cell);
    lv_obj_remove_style_all(led_);
    lv_obj_set_style_radius(led_, LV_RADIUS_CIRCLE, LV_PART_MAIN);
    lv_obj_set_clickable(led_, false);
    bang_ = make_label(cell, env.fonts.small, colors_.zone[2], "!");
    lv_obj_set_hidden(bang_, true);
  }
  const std::string &id() const override { return id_; }
  void paths(std::vector<std::string> &out) const override { out.push_back(path_); }

  void layout_done() override {
    namespace sz = esphelm::sizes;
    // Small tiles keep less padding for the text (the tile's 10 px take a word's width at 1x1 in a
    // 4x4 grid): 4 px at 104 px and below, the usual 10 px from 128 px.
    const int32_t side = std::min(lv_obj_get_width(cell_), lv_obj_get_height(cell_));
    const int32_t pad = std::clamp<int32_t>((side - 88) / 4, 4, 10);
    lv_obj_set_style_pad_all(cell_, pad, LV_PART_MAIN);
    lv_obj_update_layout(cell_);
    const int32_t w = lv_obj_get_content_width(cell_);
    const int32_t h = lv_obj_get_content_height(cell_);
    const int32_t led = std::clamp<int32_t>(std::min(w, h) * sz::SWITCH_BUTTON_LED_PERCENT / 100,
                                            sz::SWITCH_BUTTON_LED_MIN, sz::SWITCH_BUTTON_LED_MAX);
    lv_obj_set_size(led_, led, led);
    lv_obj_align(led_, LV_ALIGN_TOP_RIGHT, 0, 0);
    lv_obj_set_style_outline_width(led_, std::max<int32_t>(2, led / 4), LV_PART_MAIN);
    lv_obj_set_style_border_width(led_, std::max<int32_t>(2, led / 6), LV_PART_MAIN);
    lv_obj_align_to(bang_, led_, LV_ALIGN_OUT_LEFT_MID, -4, 0);
    // The text below the LED's row, centred.
    const int32_t box_h = std::max<int32_t>(1, h - led - 2);
    // The cap never rules out the smallest font: small tiles (1x1 in a 4x4 grid) use it.
    this->fit_(w, box_h, std::max(h * sz::SWITCH_BUTTON_MAX_LINE_PERCENT / 100, fonts_.smallest_line()));
    lv_obj_set_width(label_, w);
    lv_obj_align(label_, LV_ALIGN_BOTTOM_MID, 0, -(box_h - lv_obj_get_height(label_)) / 2);
    dirty_ = true;
  }

  void on_value(const std::string &path, ArduinoJson::JsonVariantConst v, uint32_t now) override {
    if (path != path_ || !v.is<bool>())
      return;
    known_ = true;
    on_ = v.as<bool>();
    pending_ = false;
    dirty_ = true;
  }

  void tick(uint32_t now) override {
    if (pending_ && now - pending_since_ >= PUT_CONFIRM_MS) {
      pending_ = false;
      failed_ = true;
      dirty_ = true;
      ESP_LOGW(TAG, "No confirmation for PUT %s", path_.c_str());
    }
    const bool online = !can_put_ || can_put_();
    if (online != online_) {
      online_ = online;
      dirty_ = true;
    }
    // Blink while waiting: redraw only when the phase changes.
    const bool blink = pending_ && (now / esphelm::sizes::SWITCH_BUTTON_BLINK_MS) % 2 == 1;
    if (blink != blink_) {
      blink_ = blink;
      dirty_ = true;
    }
    if (!dirty_)
      return;
    dirty_ = false;
    this->draw_();
  }

  void tap(const std::string &) override { this->pressed_(); }

 protected:
  /// The largest full font, its line height at most `max_line`, in which the text breaks at spaces
  /// into at most MAX_LINES lines no wider than `w` and fits `h`; else the smallest, cut with dots.
  void fit_(int32_t w, int32_t h, int32_t max_line) {
    const int max_lines = esphelm::sizes::SWITCH_BUTTON_MAX_LINES;
    for (int i = fonts_.count - 1; i >= 0; i--) {
      const lv_font_t *f = fonts_.ladder[i];
      if (fonts_.digits[i] || lv_font_get_line_height(f) > max_line)
        continue;
      std::string wrapped;
      int lines = 0;
      if (this->wrap_(f, w, max_lines, wrapped, lines) && lines * lv_font_get_line_height(f) <= h) {
        lv_obj_set_style_text_font(label_, f, LV_PART_MAIN);
        lv_label_set_long_mode(label_, LV_LABEL_LONG_MODE_CLIP);
        lv_label_set_text(label_, wrapped.c_str());
        lv_obj_set_height(label_, LV_SIZE_CONTENT);
        lv_obj_update_layout(label_);
        return;
      }
    }
    // Nothing fits: the smallest font, broken at spaces into at most MAX_LINES lines (as many as
    // the box holds), a word too wide for the tile cut with "..." rather than broken.
    const lv_font_t *f = smallest_font(fonts_);
    const int32_t line = lv_font_get_line_height(f);
    const int room = static_cast<int>(std::clamp<int32_t>(h / line, 1, max_lines));
    std::string wrapped;
    int lines = 0;
    this->wrap_(f, w, room, wrapped, lines, true);
    lv_obj_set_style_text_font(label_, f, LV_PART_MAIN);
    lv_label_set_long_mode(label_, LV_LABEL_LONG_MODE_CLIP);
    lv_label_set_text(label_, wrapped.c_str());
    lv_obj_set_height(label_, std::max(1, lines) * line);
  }

  /// `s` shortened to fit `w` with "..." (at least one character and the dots).
  static std::string cut_(const std::string &s, const lv_font_t *f, int32_t w) {
    std::string t = s;
    while (t.size() > 1 && text_width((t + "...").c_str(), f) > w)
      t.pop_back();
    return t + "...";
  }

  /// Greedy: words onto lines of at most `w`, at most `max_lines`; false when a word alone is wider
  /// or more lines are needed. With `cut`, it never fails: a wide word is cut with "...", and the
  /// last line ends with "..." when words are left over.
  bool wrap_(const lv_font_t *f, int32_t w, int max_lines, std::string &out, int &lines, bool cut = false) const {
    std::string line;
    out.clear();
    lines = 0;
    size_t i = 0;
    while (i < text_.size()) {
      while (i < text_.size() && text_[i] == ' ')
        i++;
      size_t j = i;
      while (j < text_.size() && text_[j] != ' ')
        j++;
      if (j == i)
        break;
      std::string word = text_.substr(i, j - i);
      i = j;
      if (text_width(word.c_str(), f) > w) {
        if (!cut)
          return false;
        word = cut_(word, f, w);
      }
      const std::string longer = line.empty() ? word : line + " " + word;
      if (text_width(longer.c_str(), f) <= w) {
        line = longer;
        continue;
      }
      if (lines + 1 >= max_lines) {
        if (!cut)
          return false;
        line = cut_(line + " " + word, f, w);  // the last line: what is left, cut
        i = text_.size();
        break;
      }
      out += (lines > 0 ? "\n" : "") + line;
      lines++;
      line = word;
    }
    if (!line.empty()) {
      out += (lines > 0 ? "\n" : "") + line;
      lines++;
    }
    return lines > 0 && lines <= max_lines;
  }

  void pressed_() {
    if (!online_) {
      ESP_LOGW(TAG, "Switch %s: offline, not sent", path_.c_str());
      return;
    }
    pending_value_ = pending_ ? !pending_value_ : !on_;
    pending_ = true;
    pending_since_ = millis();
    failed_ = false;
    dirty_ = true;
    ESP_LOGI(TAG, "PUT %s = %s", path_.c_str(), pending_value_ ? "true" : "false");
    if (put_)
      put_(path_, pending_value_);
  }

  void draw_() {
    using esphelm::switch_button::Led;
    const Led led = esphelm::switch_button::led(online_, known_, on_, pending_, failed_);
    lv_color_t fill = colors_.muted;
    lv_opa_t fill_opa = LV_OPA_COVER, outline_opa = LV_OPA_TRANSP, border_opa = LV_OPA_TRANSP;
    switch (led) {
      case Led::ON:
        fill = colors_.palette[1];  // green (red at night)
        outline_opa = LV_OPA_40;    // a soft glow
        break;
      case Led::OFF:
        fill = lv_color_mix(colors_.muted, colors_.tile, 110);
        break;
      case Led::PENDING:
        fill = colors_.zone[1];
        fill_opa = blink_ ? LV_OPA_30 : LV_OPA_COVER;
        break;
      case Led::FAILED:
        fill = colors_.zone[2];
        break;
      case Led::UNKNOWN:
        fill_opa = LV_OPA_TRANSP;
        border_opa = LV_OPA_COVER;
        break;
    }
    lv_obj_set_style_bg_color(led_, fill, LV_PART_MAIN);
    lv_obj_set_style_bg_opa(led_, fill_opa, LV_PART_MAIN);
    lv_obj_set_style_outline_color(led_, fill, LV_PART_MAIN);
    lv_obj_set_style_outline_opa(led_, outline_opa, LV_PART_MAIN);
    lv_obj_set_style_border_color(led_, colors_.muted, LV_PART_MAIN);
    lv_obj_set_style_border_opa(led_, border_opa, LV_PART_MAIN);
    // An on switch tints its tile; an unknown one greys its text.
    lv_obj_set_style_bg_color(cell_, led == Led::ON ? lv_color_mix(colors_.palette[1], colors_.tile, 40) : colors_.tile,
                              LV_PART_MAIN);
    lv_obj_set_style_text_color(label_, led == Led::UNKNOWN ? colors_.muted : colors_.text, LV_PART_MAIN);
    lv_obj_set_hidden(bang_, led != Led::FAILED);
  }

  std::string id_;
  std::string path_;
  std::string text_;
  Fonts fonts_;
  Colors colors_;
  std::function<void(const std::string &, const PutValue &)> put_;
  std::function<bool()> can_put_;
  lv_obj_t *cell_;
  lv_obj_t *label_;
  lv_obj_t *led_;
  lv_obj_t *bang_;
  bool known_{false}, on_{false}, pending_{false}, pending_value_{false}, failed_{false};
  bool online_{true}, blink_{false}, dirty_{true};
  uint32_t pending_since_{0};
};

std::unique_ptr<Widget> make_switch_widget(lv_obj_t *cell, const esphelm::Tile &tile, const WidgetEnv &env) {
  if (tile.switch_button)
    return std::make_unique<SwitchButtonWidget>(cell, tile, env);
  return std::make_unique<SwitchWidget>(cell, tile, env);
}

}  // namespace esphelm_runtime
}  // namespace esphome

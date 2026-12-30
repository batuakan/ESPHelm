// The race start timer tile (ADR-0063). Shared helpers: widget_common.h; its values:
// race_values.h; the countdown and the line: the runtime's RaceTimer.
#include "esphome/core/defines.h"

#ifdef USE_ESPHELM_EXTRA_TILES  // extra_tiles: false leaves the tile out (ADR-0064)

#include "widget_common.h"

#include <algorithm>

#include "esphome/components/esphelm_runtime/race_values.h"
#include "esphome/core/hal.h"
#include "esphome/core/log.h"

namespace esphome {
namespace esphelm_runtime {

namespace {

const char *const TAG = "esphelm.race";

void show(lv_obj_t *o, bool on) {
  if (on)
    lv_obj_set_hidden(o, false);
  else
    lv_obj_set_hidden(o, true);
}

/// A button usable or not; its label (its first child) dims with it, as states aren't inherited.
void enable(lv_obj_t *button, bool on, lv_color_t text, lv_color_t muted) {
  if (on)
    lv_obj_remove_state(button, LV_STATE_DISABLED);
  else
    lv_obj_add_state(button, LV_STATE_DISABLED);
  lv_obj_set_style_text_color(lv_obj_get_child(button, 0), on ? text : muted, LV_PART_MAIN);
}

}  // namespace

/**
 * Race timer, for the signalk-racer plugin: the caption ("Start in") above the countdown, big,
 * amber in the last minute and red in the last 10 s; below it Start (or Sync), −1, +1 and Reset;
 * the line ("Line 84 m", the time to it, or "OCS 3 m"), the time to burn, the favoured end, and the
 * Boat end / Pin end buttons that set the line's ends at the bow. Every value is signalk-racer's
 * and every button a PUT to it, enabled while the display is online and signalk-racer is there.
 * Rows drop as race_rows() says; the buttons always stay. Every race timer on the display shows
 * the same countdown. Memory: 22 LVGL objects.
 */
class RaceWidget : public Widget {
 public:
  RaceWidget(lv_obj_t *cell, const esphelm::Tile &tile, const WidgetEnv &env)
      : id_(tile.id),
        colors_(env.colors),
        fonts_(env.fonts),
        cell_(cell),
        touch_(env.touch),
        command_(env.race_command),
        can_put_(env.can_put) {
    v_.init(tile, env, millis());
    online_ = can_put_ && can_put_();
    const Colors &c = colors_;
    lv_obj_set_clickable(cell, false);
    caption_ = make_label(cell, env.fonts.small, c.muted, v_.caption);
    countdown_ = make_label(cell, env.fonts.value, c.text, v_.countdown);
    static const char *const CONTROLS[4][2] = {{"sync", "Start"}, {"minus", "-1"}, {"plus", "+1"}, {"reset", "Reset"}};
    for (int i = 0; i < 4; i++)
      controls_[i] = add_button_(CONTROLS[i][0], CONTROLS[i][1]);
    static const char *const LEFT[3] = {"", "Burn", "Favoured"};
    for (int i = 0; i < 3; i++) {
      left_[i] = make_label(cell, env.fonts.small, i == 0 ? c.text : c.muted, LEFT[i]);
      right_[i] = make_label(cell, env.fonts.small, c.text, "");
    }
    pings_[0] = add_button_("boat", "Boat end");
    pings_[1] = add_button_("pin", "Pin end");
  }
  const std::string &id() const override { return id_; }
  void paths(std::vector<std::string> &out) const override { v_.paths(out); }

  void layout_done() override {
    namespace r = esphelm::race;
    const int32_t w = lv_obj_get_content_width(cell_);
    const int32_t h = lv_obj_get_content_height(cell_);
    const bool want[r::ROWS] = {true, true, true, true, true, touch_};
    const lv_font_t *f;
    rows_ = race_rows(fonts_, w, h, want, f);
    w_ = w;
    lv_obj_set_style_text_font(caption_, f, LV_PART_MAIN);
    for (int i = 0; i < 3; i++) {
      lv_obj_set_style_text_font(left_[i], f, LV_PART_MAIN);
      lv_obj_set_style_text_font(right_[i], f, LV_PART_MAIN);
    }
    show(caption_, rows_.show[r::ROW_CAPTION]);
    lv_obj_align(caption_, LV_ALIGN_TOP_MID, 0, 0);
    // The countdown: as wide as a race time can get, in the band.
    const lv_font_t *cf = fit_font(fonts_, "0:00:00", w, rows_.height);
    lv_obj_set_style_text_font(countdown_, cf, LV_PART_MAIN);
    lv_obj_align(countdown_, LV_ALIGN_TOP_MID, 0, rows_.top + std::max<int32_t>(0, (rows_.height - line_height(cf)) / 2));
    // The rows below, in order.
    int32_t y = rows_.top + rows_.height;
    const int32_t gap = std::max<int32_t>(4, w / 60);
    place_buttons_(controls_, 4, y, w, gap, f);
    y += rows_.button;
    const int rows[3] = {r::ROW_LINE, r::ROW_BURN, r::ROW_FAVOURED};
    for (int i = 0; i < 3; i++) {
      row_on_[i] = rows_.show[rows[i]];
      lv_obj_align(left_[i], LV_ALIGN_TOP_LEFT, 0, y);
      lv_obj_align(right_[i], LV_ALIGN_TOP_RIGHT, 0, y);
      if (row_on_[i])
        y += rows_.line;
    }
    pings_on_ = rows_.show[r::ROW_PINGS];
    for (auto *p : pings_)
      show(p, pings_on_);
    if (pings_on_)
      place_buttons_(pings_, 2, y, w, gap, f);
    draw_();
  }

  void on_value(const std::string &path, ArduinoJson::JsonVariantConst v, uint32_t now) override {
    v_.on_value(path, v, now);
  }
  void tick(uint32_t now) override {
    const bool online = can_put_ && can_put_();
    if (v_.due(now) || online != online_) {
      online_ = online;
      draw_();
    }
  }

  void tap(const std::string &part) override {
    static const char *const PARTS[] = {"sync", "minus", "plus", "reset", "boat", "pin"};
    for (const char *p : PARTS) {
      if (part == p) {
        if (command_)
          command_(part);
        return;
      }
    }
    ESP_LOGW(TAG, "Race %s: no button \"%s\"", id_.c_str(), part.c_str());
  }

 protected:
  lv_obj_t *add_button_(const char *part, const char *title) {
    lv_obj_t *btn = lv_button_create(cell_);
    lv_obj_set_style_radius(btn, 10, LV_PART_MAIN);
    lv_obj_set_style_shadow_width(btn, 0, LV_PART_MAIN);
    lv_obj_set_style_pad_all(btn, 0, LV_PART_MAIN);
    lv_obj_set_style_bg_opa(btn, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_bg_color(btn, colors_.background, LV_PART_MAIN);
    lv_obj_set_style_border_width(btn, 1, LV_PART_MAIN);
    lv_obj_set_style_border_color(btn, colors_.accent, LV_PART_MAIN);
    lv_obj_set_style_recolor_opa(btn, LV_OPA_TRANSP, LV_STATE_DISABLED);
    lv_obj_set_style_bg_color(btn, colors_.background, LV_STATE_DISABLED);
    lv_obj_set_style_border_color(btn, colors_.muted, LV_STATE_DISABLED);
    lv_obj_t *label = make_label(btn, fonts_.small, colors_.text, title);
    lv_obj_center(label);
    parts_.push_back(part);
    lv_obj_set_user_data(btn, reinterpret_cast<void *>(parts_.size() - 1));
    lv_obj_add_event_cb(
        btn,
        [](lv_event_t *e) {
          auto *self = static_cast<RaceWidget *>(lv_event_get_user_data(e));
          auto *target = static_cast<lv_obj_t *>(lv_event_get_current_target(e));
          self->tap(self->parts_[reinterpret_cast<uintptr_t>(lv_obj_get_user_data(target))]);
        },
        LV_EVENT_CLICKED, this);
    return btn;
  }

  void place_buttons_(lv_obj_t *const *buttons, int n, int32_t y, int32_t w, int32_t gap, const lv_font_t *f) {
    const int32_t bw = (w - gap * (n - 1)) / n;
    const int32_t bh = rows_.button - gap / 2;
    for (int i = 0; i < n; i++) {
      lv_obj_set_size(buttons[i], bw, bh);
      lv_obj_set_pos(buttons[i], i * (bw + gap), y + gap / 4);
      lv_obj_t *label = lv_obj_get_child(buttons[i], 0);
      lv_obj_set_style_text_font(label, f, LV_PART_MAIN);
    }
  }

  void draw_() {
    namespace r = esphelm::race;
    set_text(caption_, shown_[0], v_.caption);
    set_text(countdown_, shown_[1], v_.countdown);
    const lv_color_t cc = v_.urgency == RaceUrgency::LAST_TEN
                              ? colors_.zone[static_cast<int>(esphelm::ZoneState::ALARM)]
                          : v_.urgency == RaceUrgency::LAST_MINUTE
                              ? colors_.zone[static_cast<int>(esphelm::ZoneState::WARN)]
                              : colors_.text;
    lv_obj_set_style_text_color(countdown_, cc, LV_PART_MAIN);
    set_text(left_[0], shown_[2], v_.line_left);
    set_text(right_[0], shown_[3], v_.line_right);
    lv_obj_set_style_text_color(left_[0], v_.ocs ? colors_.zone[static_cast<int>(esphelm::ZoneState::ALARM)] : colors_.text,
                                LV_PART_MAIN);
    set_text(right_[1], shown_[4], v_.burn);
    set_text(right_[2], shown_[5], v_.favoured);
    for (int i = 0; i < 3; i++)
      show_row(left_[i], right_[i], row_on_[i], w_);
    // Start until it runs, then Sync; −1 / +1 and Sync do nothing once racing, Reset nothing idle;
    // nothing works offline or without signalk-racer.
    const bool live = online_ && v_.racer;
    const bool racing = v_.phase == r::Phase::RACING;
    const bool idle = v_.phase == r::Phase::IDLE;
    set_text(lv_obj_get_child(controls_[0], 0), shown_[6], idle ? "Start" : "Sync");
    enable(controls_[0], live && !racing, colors_.text, colors_.muted);
    enable(controls_[1], live && !racing, colors_.text, colors_.muted);
    enable(controls_[2], live && !racing, colors_.text, colors_.muted);
    enable(controls_[3], live && !idle, colors_.text, colors_.muted);
    // An end that is set has its button filled.
    const bool set[2] = {v_.has_boat, v_.has_pin};
    for (int i = 0; i < 2; i++) {
      enable(pings_[i], live, set[i] ? colors_.tile : colors_.text, colors_.muted);
      lv_obj_set_style_bg_color(pings_[i], set[i] ? colors_.accent : colors_.background, LV_PART_MAIN);
      lv_obj_set_style_bg_color(pings_[i], set[i] ? colors_.accent : colors_.background, LV_STATE_DISABLED);
    }
  }

  std::string id_;
  Colors colors_;
  Fonts fonts_;
  lv_obj_t *cell_;
  bool touch_;
  RaceValues v_;
  esphelm::race::Rows rows_;
  lv_obj_t *caption_, *countdown_;
  lv_obj_t *controls_[4];
  lv_obj_t *left_[3], *right_[3];
  lv_obj_t *pings_[2];
  std::vector<std::string> parts_;
  bool row_on_[3]{};
  bool pings_on_{false};
  std::function<void(const std::string &)> command_;
  std::function<bool()> can_put_;
  bool online_{false};
  int32_t w_{0};
  std::string shown_[7];
};

std::unique_ptr<Widget> make_race_widget(lv_obj_t *cell, const esphelm::Tile &tile, const WidgetEnv &env) {
  return std::make_unique<RaceWidget>(cell, tile, env);
}

}  // namespace esphelm_runtime
}  // namespace esphome

#endif  // USE_ESPHELM_EXTRA_TILES

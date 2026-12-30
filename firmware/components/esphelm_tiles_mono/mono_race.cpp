// The mono race start timer tile (ADR-0063). Shared helpers: mono_common.h; its values:
// race_values.h; the countdown and the line: the runtime's RaceTimer.
#include "mono_common.h"

#include <algorithm>

#include "esphome/components/esphelm_runtime/race_values.h"
#include "esphome/core/hal.h"
#include "esphome/core/log.h"

namespace esphome {
namespace esphelm_runtime {
namespace mono {

namespace {

const char *const TAG = "esphelm.race";

void show(lv_obj_t *o, bool on) {
  if (on)
    lv_obj_set_hidden(o, false);
  else
    lv_obj_set_hidden(o, true);
}

}  // namespace

/**
 * The colour race timer's layout in the ink, for the signalk-racer plugin. Its buttons are outlined
 * boxes (no LVGL button: the mono set doesn't build one), a set end's filled, an unusable one (off
 * line, or no signalk-racer) without its outline. The last minute shows as the heavy frame, the
 * last 10 s as the inverted tile, as zones do. Without a touchscreen (the RLCD) the end buttons
 * are left out and BOOT starts and syncs (runtime.cpp). Memory: 22 LVGL objects.
 */
class RaceWidget : public Widget {
 public:
  RaceWidget(lv_obj_t *cell, const esphelm::Tile &tile, const WidgetEnv &env)
      : id_(tile.id),
        fonts_(env.fonts),
        cell_(cell),
        frame_(cell, env.colors),
        touch_(env.touch),
        command_(env.race_command),
        can_put_(env.can_put) {
    v_.init(tile, env, millis());
    online_ = can_put_ && can_put_();
    caption_ = label(cell, env.fonts.small, v_.caption);
    countdown_ = label(cell, env.fonts.value, v_.countdown);
    static const char *const CONTROLS[4][2] = {{"sync", "Start"}, {"minus", "-1"}, {"plus", "+1"}, {"reset", "Reset"}};
    for (int i = 0; i < 4; i++)
      controls_[i] = add_button_(CONTROLS[i][0], CONTROLS[i][1]);
    static const char *const LEFT[3] = {"", "Burn", "Favoured"};
    for (int i = 0; i < 3; i++) {
      left_[i] = label(cell, env.fonts.small, LEFT[i]);
      right_[i] = label(cell, env.fonts.small, "");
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
    const lv_font_t *cf = fit_font(fonts_, "0:00:00", w, rows_.height);
    lv_obj_set_style_text_font(countdown_, cf, LV_PART_MAIN);
    lv_obj_align(countdown_, LV_ALIGN_TOP_MID, 0, rows_.top + std::max<int32_t>(0, (rows_.height - line_height(cf)) / 2));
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
    const bool pings = rows_.show[r::ROW_PINGS];
    for (auto *p : pings_)
      show(p, pings);
    if (pings)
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
    lv_obj_t *box = lv_obj_create(cell_);
    lv_obj_remove_style_all(box);
    lv_obj_set_clickable(box, true);
    lv_obj_set_scrollable(box, false);
    lv_obj_set_style_radius(box, RADIUS, LV_PART_MAIN);
    lv_obj_set_style_border_width(box, FRAME, LV_PART_MAIN);
    lv_obj_set_style_border_opa(box, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_bg_opa(box, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_t *l = label(box, fonts_.small, title);
    lv_obj_center(l);
    parts_.push_back(part);
    lv_obj_set_user_data(box, reinterpret_cast<void *>(parts_.size() - 1));
    lv_obj_add_event_cb(
        box,
        [](lv_event_t *e) {
          auto *self = static_cast<RaceWidget *>(lv_event_get_user_data(e));
          auto *target = static_cast<lv_obj_t *>(lv_event_get_current_target(e));
          if (lv_obj_has_state(target, LV_STATE_DISABLED))
            return;
          self->tap(self->parts_[reinterpret_cast<uintptr_t>(lv_obj_get_user_data(target))]);
        },
        LV_EVENT_CLICKED, this);
    return box;
  }

  void place_buttons_(lv_obj_t *const *buttons, int n, int32_t y, int32_t w, int32_t gap, const lv_font_t *f) {
    const int32_t bw = (w - gap * (n - 1)) / n;
    const int32_t bh = rows_.button - gap / 2;
    for (int i = 0; i < n; i++) {
      lv_obj_set_size(buttons[i], bw, bh);
      lv_obj_set_pos(buttons[i], i * (bw + gap), y + gap / 4);
      lv_obj_set_style_text_font(lv_obj_get_child(buttons[i], 0), f, LV_PART_MAIN);
    }
  }

  /// A button in the tile's ink: outlined when usable, bare when not, filled when `filled`.
  void style_button_(lv_obj_t *b, bool usable, bool filled) {
    if (usable)
      lv_obj_remove_state(b, LV_STATE_DISABLED);
    else
      lv_obj_add_state(b, LV_STATE_DISABLED);
    lv_obj_set_style_border_color(b, frame_.ink(), LV_PART_MAIN);
    lv_obj_set_style_border_opa(b, usable || filled ? LV_OPA_COVER : LV_OPA_TRANSP, LV_PART_MAIN);
    lv_obj_set_style_bg_color(b, filled ? frame_.ink() : frame_.paper(), LV_PART_MAIN);
    lv_obj_set_style_text_color(b, filled ? frame_.paper() : frame_.ink(), LV_PART_MAIN);
  }

  void draw_() {
    namespace r = esphelm::race;
    set_text(caption_, shown_[0], v_.caption);
    set_text(countdown_, shown_[1], v_.countdown);
    frame_.show(v_.urgency != RaceUrgency::NORMAL,
                v_.urgency == RaceUrgency::LAST_TEN ? esphelm::ZoneState::ALARM : esphelm::ZoneState::WARN);
    set_text(left_[0], shown_[2], v_.line_left);
    set_text(right_[0], shown_[3], v_.line_right);
    set_text(right_[1], shown_[4], v_.burn);
    set_text(right_[2], shown_[5], v_.favoured);
    for (int i = 0; i < 3; i++)
      show_row(left_[i], right_[i], row_on_[i], w_);
    const bool live = online_ && v_.racer;
    const bool racing = v_.phase == r::Phase::RACING;
    const bool idle = v_.phase == r::Phase::IDLE;
    set_text(lv_obj_get_child(controls_[0], 0), shown_[6], idle ? "Start" : "Sync");
    style_button_(controls_[0], live && !racing, false);
    style_button_(controls_[1], live && !racing, false);
    style_button_(controls_[2], live && !racing, false);
    style_button_(controls_[3], live && !idle, false);
    style_button_(pings_[0], live, v_.has_boat);
    style_button_(pings_[1], live, v_.has_pin);
  }

  std::string id_;
  Fonts fonts_;
  lv_obj_t *cell_;
  Frame frame_;
  bool touch_;
  RaceValues v_;
  esphelm::race::Rows rows_;
  lv_obj_t *caption_, *countdown_;
  lv_obj_t *controls_[4];
  lv_obj_t *left_[3], *right_[3];
  lv_obj_t *pings_[2];
  std::vector<std::string> parts_;
  bool row_on_[3]{};
  std::function<void(const std::string &)> command_;
  std::function<bool()> can_put_;
  bool online_{false};
  int32_t w_{0};
  std::string shown_[7];
};

std::unique_ptr<Widget> make_race(lv_obj_t *cell, const esphelm::Tile &tile, const WidgetEnv &env) {
  return std::make_unique<RaceWidget>(cell, tile, env);
}

}  // namespace mono
}  // namespace esphelm_runtime
}  // namespace esphome

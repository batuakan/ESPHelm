// The hvac tile (ADR-0053): power, the current temperature, − / + for a target or a level, modes and a
// status text, all through SignalK paths and PUTs. Shared helpers: widget_common.h; the arithmetic and
// text: esphelm_hvac.h (mirrors packages/schema/src/hvac.ts).
//
// Memory: about 20 LVGL objects (4 labels, a switch, 2 buttons with labels, 2 setpoint labels, up to
// 4 mode buttons with labels) and a few strings; nothing is allocated per value update.
#include "esphome/core/defines.h"

#ifdef USE_ESPHELM_EXTRA_TILES  // extra_tiles: false leaves the tile out (ADR-0064)

#include "widget_common.h"

#include <algorithm>
#include <cmath>

#include "esphome/components/esphelm_runtime/esphelm_hvac.h"
#include "esphome/components/esphelm_runtime/esphelm_sizes.h"
#include "esphome/core/hal.h"
#include "esphome/core/log.h"

namespace esphome {
namespace esphelm_runtime {

static const char *const TAG = "esphelm.widget";

// − / + taps are sent as one PUT this long after the last one.
static const uint32_t HVAC_SEND_DELAY_MS = 1000;

class HvacWidget : public Widget {
 public:
  HvacWidget(lv_obj_t *cell, const esphelm::Tile &tile, const WidgetEnv &env)
      : id_(tile.id), cfg_(tile.hvac ? tile.hvac : std::make_shared<const esphelm::HvacConfig>()),
        colors_(env.colors), fonts_(env.fonts), cell_(cell), put_(env.put), can_put_(env.can_put),
        stale_ms_(env.default_stale_ms) {
    const uint32_t now = millis();
    power_ms_ = mode_ms_ = status_ms_ = now;
    if (cfg_->has_temperature) {
      temp_.item = cfg_->temperature;
      temp_.stale_ms = stale_ms(cfg_->temperature, env);
      temp_.last_value_ms = now;
    }
    setpoints_[0].cfg = &cfg_->target;
    setpoints_[1].cfg = &cfg_->level;
    for (Setpoint &sp : setpoints_) {
      sp.decimals = esphelm::hvac::decimals(sp.cfg->step, sp.cfg->data.decimals);
      sp.ms = now;
    }

    caption_ = make_label(cell, env.fonts.small, env.colors.muted, tile.data.label);
    lv_label_set_long_mode(caption_, LV_LABEL_LONG_MODE_DOTS);
    power_label_ = make_label(cell, env.fonts.small, env.colors.muted, "--");
    temp_label_ = make_label(cell, env.fonts.value, env.colors.text, "--");
    sub_label_ = make_label(cell, env.fonts.small, env.colors.muted, "");
    lv_label_set_long_mode(sub_label_, LV_LABEL_LONG_MODE_DOTS);

    sw_ = lv_switch_create(cell);
    lv_obj_set_style_bg_color(sw_, env.colors.background, LV_PART_MAIN);
    lv_obj_set_style_bg_color(sw_, env.colors.accent,
                              static_cast<lv_style_selector_t>(LV_PART_INDICATOR) | LV_STATE_CHECKED);
    lv_obj_set_style_bg_color(sw_, env.colors.text, LV_PART_KNOB);
    lv_obj_set_style_bg_color(sw_, env.colors.tile, static_cast<lv_style_selector_t>(LV_PART_KNOB) | LV_STATE_CHECKED);
    // The default theme greys a disabled switch out far too brightly at night.
    lv_obj_set_style_recolor_opa(sw_, LV_OPA_TRANSP, LV_STATE_DISABLED);
    lv_obj_add_event_cb(
        sw_, [](lv_event_t *e) { static_cast<HvacWidget *>(lv_event_get_user_data(e))->toggled_(); },
        LV_EVENT_VALUE_CHANGED, this);

    set_caption_ = make_label(cell, env.fonts.small, env.colors.muted, "");
    set_value_ = make_label(cell, env.fonts.label, env.colors.text, "--");
    minus_ = add_button_("minus", "-");
    plus_ = add_button_("plus", "+");
    char title[40];
    for (const esphelm::HvacMode &m : cfg_->modes) {
      esphelm::hvac::mode_title(m.value.c_str(), m.label.c_str(), title, sizeof(title));
      modes_.push_back(add_button_("mode:" + m.value, title));
    }
  }

  const std::string &id() const override { return id_; }

  void paths(std::vector<std::string> &out) const override {
    out.push_back(cfg_->power_path);
    if (cfg_->has_temperature)
      out.push_back(cfg_->temperature.path);
    if (cfg_->has_target)
      out.push_back(cfg_->target.data.path);
    if (cfg_->has_level)
      out.push_back(cfg_->level.data.path);
    if (!cfg_->mode_path.empty())
      out.push_back(cfg_->mode_path);
    if (!cfg_->status_path.empty())
      out.push_back(cfg_->status_path);
  }

  void layout_done() override {
    const int32_t w = lv_obj_get_content_width(cell_);
    const int32_t h = lv_obj_get_content_height(cell_);
    controls_ = w >= esphelm::sizes::HVAC_CONTROLS_WIDTH && h >= esphelm::sizes::HVAC_CONTROLS_HEIGHT;
    const int32_t small_h = lv_font_get_line_height(fonts_.small);
    // One line each: a label cut with dots wraps unless its height is fixed.
    for (lv_obj_t *l : {caption_, power_label_, sub_label_, set_caption_})
      lv_obj_set_height(l, small_h);
    const int32_t gap = 6;
    const bool setpoints = cfg_->has_target || cfg_->has_level;

    // Header: the caption, and the power state (with the switch when there are controls). The
    // power text has a fixed box sized for its widest text ("Off !"), right-aligned, so changing
    // text never runs under the switch.
    const int32_t track = controls_ ? std::max<int32_t>(small_h, std::min<int32_t>(40, h / 7)) : 0;
    const int32_t header_h = std::max(small_h, track);
    const int32_t power_w = text_width("Off !", fonts_.small) + 2;
    const int32_t switch_w = controls_ ? track * 2 + gap : 0;
    lv_obj_set_width(power_label_, power_w);
    lv_obj_set_style_text_align(power_label_, LV_TEXT_ALIGN_RIGHT, LV_PART_MAIN);
    lv_label_set_long_mode(power_label_, LV_LABEL_LONG_MODE_CLIP);
    if (controls_) {
      lv_obj_set_hidden(sw_, false);
      lv_obj_set_size(sw_, track * 2, track);
      lv_obj_align(sw_, LV_ALIGN_TOP_RIGHT, 0, 0);
    } else {
      lv_obj_set_hidden(sw_, true);
    }
    lv_obj_align(power_label_, LV_ALIGN_TOP_RIGHT, -switch_w, (header_h - small_h) / 2);
    lv_obj_set_width(caption_, std::max<int32_t>(0, w - switch_w - power_w - gap));
    lv_obj_align(caption_, LV_ALIGN_TOP_LEFT, 0, (header_h - small_h) / 2);

    // Rows at the bottom: the modes, above them the − / + row (controls); else one status line.
    int32_t bottom = 0;
    const bool show_modes = controls_ && !modes_.empty();
    const int32_t btn_h = std::max<int32_t>(44, std::min<int32_t>(72, h / 5));
    const int32_t mode_h = std::max<int32_t>(36, btn_h * 3 / 4);
    for (Button &b : modes_) {
      if (show_modes)
        lv_obj_set_hidden(b.obj, false);
      else
        lv_obj_set_hidden(b.obj, true);
    }
    if (show_modes) {
      const int32_t n = static_cast<int32_t>(modes_.size());
      const int32_t bw = (w - gap * (n - 1)) / n;
      for (int32_t i = 0; i < n; i++) {
        lv_obj_set_size(modes_[i].obj, bw, mode_h);
        lv_obj_align(modes_[i].obj, LV_ALIGN_BOTTOM_LEFT, i * (bw + gap), 0);
      }
      bottom += mode_h + gap;
    }
    row_shown_ = controls_ && setpoints;
    for (lv_obj_t *o : {minus_.obj, plus_.obj}) {
      if (row_shown_)
        lv_obj_set_hidden(o, false);
      else
        lv_obj_set_hidden(o, true);
    }
    if (row_shown_) {
      // The centre gets room for its widest text ("Target", "36 °C"); the buttons the rest, at
      // most square, at least 40 px.
      const int32_t needed = std::max(text_width(sample_().c_str(), fonts_.label), text_width("Target", fonts_.small)) + 4;
      const int32_t bw = std::max<int32_t>(40, std::min<int32_t>(btn_h, (w - 2 * gap - needed) / 2));
      const int32_t centre_w = std::max<int32_t>(0, w - 2 * bw - 2 * gap);
      lv_obj_set_size(minus_.obj, bw, btn_h);
      lv_obj_set_size(plus_.obj, bw, btn_h);
      lv_obj_align(minus_.obj, LV_ALIGN_BOTTOM_LEFT, 0, -bottom);
      lv_obj_align(plus_.obj, LV_ALIGN_BOTTOM_RIGHT, 0, -bottom);
      lv_obj_set_style_text_font(minus_.label, fit_font(fonts_, "-", bw, btn_h, 1, fonts_.value), LV_PART_MAIN);
      lv_obj_set_style_text_font(plus_.label, fit_font(fonts_, "+", bw, btn_h, 1, fonts_.value), LV_PART_MAIN);
      const lv_font_t *value_font = fit_font(fonts_, sample_().c_str(), centre_w, btn_h - small_h, 1, fonts_.label);
      lv_obj_set_style_text_font(set_value_, value_font, LV_PART_MAIN);
      lv_obj_set_height(set_value_, lv_font_get_line_height(value_font));
      for (lv_obj_t *l : {set_caption_, set_value_}) {
        lv_obj_set_width(l, centre_w);
        lv_obj_set_style_text_align(l, LV_TEXT_ALIGN_CENTER, LV_PART_MAIN);
        lv_label_set_long_mode(l, LV_LABEL_LONG_MODE_DOTS);
      }
      const int32_t value_h = lv_font_get_line_height(value_font);
      const int32_t top = h - bottom - btn_h + std::max<int32_t>(0, (btn_h - small_h - value_h) / 2);
      lv_obj_align(set_caption_, LV_ALIGN_TOP_MID, 0, top);
      lv_obj_align(set_value_, LV_ALIGN_TOP_MID, 0, top + small_h);
      bottom += btn_h + gap;
    } else {
      // Status only: the setpoint as one small line ("Target 22 °C") at the bottom.
      lv_obj_set_style_text_font(set_value_, fonts_.small, LV_PART_MAIN);
      lv_obj_set_height(set_value_, small_h);
      lv_obj_set_hidden(set_caption_, true);
      lv_obj_set_width(set_value_, w);
      lv_obj_set_style_text_align(set_value_, LV_TEXT_ALIGN_CENTER, LV_PART_MAIN);
      lv_label_set_long_mode(set_value_, LV_LABEL_LONG_MODE_DOTS);
      if (setpoints) {
        lv_obj_align(set_value_, LV_ALIGN_BOTTOM_MID, 0, 0);
        bottom += small_h;
      } else {
        lv_obj_set_hidden(set_value_, true);
      }
    }

    // The middle: the temperature as large as fits, the status line under it.
    const int32_t middle_h = std::max<int32_t>(0, h - header_h - bottom - gap);
    const bool sub = cfg_->has_temperature ? (!cfg_->temperature.label.empty() || !cfg_->status_path.empty())
                                           : !cfg_->status_path.empty();
    const int32_t sub_h = sub ? small_h : 0;
    if (cfg_->has_temperature) {
      const std::string sample = value_sample(cfg_->temperature.decimals) + unit_suffix_();
      const lv_font_t *font = fit_font(fonts_, sample.c_str(), w, std::max<int32_t>(0, middle_h - sub_h));
      lv_obj_set_style_text_font(temp_label_, font, LV_PART_MAIN);
      lv_obj_set_hidden(temp_label_, false);
    } else {
      lv_obj_set_hidden(temp_label_, true);
    }
    const int32_t temp_h = cfg_->has_temperature ? lv_font_get_line_height(lv_obj_get_style_text_font(temp_label_, LV_PART_MAIN)) : 0;
    lv_obj_set_width(temp_label_, w);
    lv_obj_set_style_text_align(temp_label_, LV_TEXT_ALIGN_CENTER, LV_PART_MAIN);
    lv_obj_set_width(sub_label_, w);
    lv_obj_set_style_text_align(sub_label_, LV_TEXT_ALIGN_CENTER, LV_PART_MAIN);
    const int32_t block = temp_h + sub_h;
    const int32_t middle_top = header_h + gap + std::max<int32_t>(0, (middle_h - block) / 2);
    lv_obj_align(temp_label_, LV_ALIGN_TOP_MID, 0, middle_top);
    lv_obj_align(sub_label_, LV_ALIGN_TOP_MID, 0, middle_top + temp_h);
    if (sub && middle_h >= block)
      lv_obj_set_hidden(sub_label_, false);
    else
      lv_obj_set_hidden(sub_label_, true);
    dirty_ = true;
    temp_.dirty = true;
  }

  void on_value(const std::string &path, ArduinoJson::JsonVariantConst v, uint32_t now) override {
    if (path == cfg_->power_path && (v.is<bool>() || v.is<double>())) {
      const bool on = v.is<bool>() ? v.as<bool>() : v.as<double>() != 0;
      power_known_ = true;
      power_on_ = on;
      power_ms_ = now;
      if (power_pending_ && on == power_wanted_)
        power_pending_ = false;
      dirty_ = true;
    }
    if (cfg_->has_temperature && path == temp_.item.path)
      temp_.set(v, now);
    for (int k = 0; k < 2; k++) {
      Setpoint &sp = setpoints_[k];
      if (!(k == 0 ? cfg_->has_target : cfg_->has_level) || path != sp.cfg->data.path)
        continue;
      double d;
      if (!display_number(v, sp.cfg->data.unit, d))
        continue;
      sp.known = true;
      sp.value = d;
      sp.ms = now;
      // The display's request confirmed: the server's value is the one sent (within half a step).
      if (sp.editing && sp.sent && std::fabs(d - sp.shown) <= sp.cfg->step / 2 + 1e-6)
        sp.editing = false;
      dirty_ = true;
    }
    if (!cfg_->mode_path.empty() && path == cfg_->mode_path && v.is<const char *>()) {
      mode_ = v.as<const char *>();
      mode_known_ = true;
      mode_ms_ = now;
      if (mode_pending_ >= 0 && mode_ == cfg_->modes[mode_pending_].value)
        mode_pending_ = -1;
      dirty_ = true;
    }
    if (!cfg_->status_path.empty() && path == cfg_->status_path) {
      status_ = v.is<const char *>() ? printable(v.as<const char *>()).substr(0, 24) : std::string();
      status_ms_ = now;
      dirty_ = true;
    }
  }

  void tick(uint32_t now) override {
    const bool online = can_put_ && can_put_();
    if (online != online_) {
      online_ = online;
      dirty_ = true;
    }
    if (power_pending_ && now - power_since_ >= PUT_CONFIRM_MS) {
      ESP_LOGW(TAG, "Hvac %s: no confirmation for power %s", id_.c_str(), power_wanted_ ? "on" : "off");
      power_pending_ = false;
      power_failed_ = true;
      dirty_ = true;
    }
    if (mode_pending_ >= 0 && now - mode_since_ >= PUT_CONFIRM_MS) {
      ESP_LOGW(TAG, "Hvac %s: no confirmation for mode %s", id_.c_str(), cfg_->modes[mode_pending_].value.c_str());
      mode_pending_ = -1;
      mode_failed_ = true;
      dirty_ = true;
    }
    for (Setpoint &sp : setpoints_) {
      if (sp.editing && !sp.sent && now >= sp.send_at)
        send_setpoint_(sp, now);
      if (sp.editing && sp.sent && now - sp.sent_ms >= PUT_CONFIRM_MS) {
        ESP_LOGW(TAG, "Hvac %s: no confirmation for %s", id_.c_str(), sp.cfg->data.path.c_str());
        sp.editing = false;
        sp.failed = true;
        dirty_ = true;
      }
    }
    // Stale values are shown as "--" once, when they go stale.
    const bool stale = now - power_ms_ > stale_ms_ || now - mode_ms_ > stale_ms_ || now - status_ms_ > stale_ms_ ||
                       now - setpoints_[0].ms > stale_ms_ || now - setpoints_[1].ms > stale_ms_;
    if (stale != stale_seen_) {
      stale_seen_ = stale;
      dirty_ = true;
    }
    bool temp_stale;
    if (cfg_->has_temperature && temp_.due(now, temp_stale))
      set_text(temp_label_, temp_shown_, temp_stale || !temp_.has_number ? "--" : temp_.text + unit_suffix_());
    if (!dirty_ || now - last_draw_ms_ < DRAW_INTERVAL_MS)
      return;
    dirty_ = false;
    last_draw_ms_ = now;
    redraw_(now);
  }

  void tap(const std::string &part) override {
    if (part.empty() || part == "power") {
      if (!usable_()) {
        ESP_LOGW(TAG, "Hvac %s: power ignored (%s)", id_.c_str(), why_not_());
        return;
      }
      // Like a touch: flip the switch, which fires LV_EVENT_VALUE_CHANGED.
      if (lv_obj_has_state(sw_, LV_STATE_CHECKED))
        lv_obj_remove_state(sw_, LV_STATE_CHECKED);
      else
        lv_obj_add_state(sw_, LV_STATE_CHECKED);
      lv_obj_send_event(sw_, LV_EVENT_VALUE_CHANGED, nullptr);
      return;
    }
    if (part == "minus" || part == "plus") {
      adjust_(part == "plus" ? 1 : -1);
      return;
    }
    for (size_t i = 0; i < modes_.size(); i++) {
      if (modes_[i].part == part) {
        press_mode_(i);
        return;
      }
    }
    ESP_LOGW(TAG, "Hvac %s: no button \"%s\"", id_.c_str(), part.c_str());
  }

 protected:
  struct Button {
    std::string part;
    lv_obj_t *obj{nullptr};
    lv_obj_t *label{nullptr};
  };
  struct Setpoint {
    const esphelm::HvacSetpoint *cfg{nullptr};
    int decimals{0};
    bool known{false};
    double value{0};       // the server's, in the display unit
    uint32_t ms{0};        // when it last came
    bool editing{false};   // − / + pressed: `shown` is ours until the server confirms it
    double shown{0};
    bool sent{false};
    uint32_t send_at{0}, sent_ms{0};
    bool failed{false};
  };

  Button add_button_(const std::string &part, const std::string &title) {
    lv_obj_t *btn = lv_button_create(cell_);
    lv_obj_set_style_radius(btn, 10, LV_PART_MAIN);
    lv_obj_set_style_shadow_width(btn, 0, LV_PART_MAIN);
    lv_obj_set_style_bg_opa(btn, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_bg_color(btn, colors_.background, LV_PART_MAIN);
    lv_obj_set_style_recolor_opa(btn, LV_OPA_TRANSP, LV_STATE_DISABLED);
    lv_obj_set_style_bg_color(btn, colors_.background, LV_STATE_DISABLED);
    lv_obj_set_style_border_color(btn, colors_.accent, LV_PART_MAIN);
    lv_obj_t *label = make_label(btn, fonts_.small, colors_.text, title);
    lv_obj_center(label);
    buttons_parts_.push_back(part);
    lv_obj_set_user_data(btn, reinterpret_cast<void *>(buttons_parts_.size() - 1));
    lv_obj_add_event_cb(
        btn,
        [](lv_event_t *e) {
          auto *self = static_cast<HvacWidget *>(lv_event_get_user_data(e));
          auto *target = static_cast<lv_obj_t *>(lv_event_get_current_target(e));
          self->tap(self->buttons_parts_[reinterpret_cast<uintptr_t>(lv_obj_get_user_data(target))]);
        },
        LV_EVENT_CLICKED, this);
    return Button{part, btn, label};
  }

  bool usable_() const { return controls_ && online_; }
  const char *why_not_() const { return !controls_ ? "tile too small for controls" : "offline"; }

  /// The − / + row now: the current mode's, else the pending mode's, else the default.
  esphelm::hvac::Adjusts adjusts_() const {
    int picked = -1;
    const std::string *mode = mode_pending_ >= 0 ? &cfg_->modes[mode_pending_].value : mode_known_ ? &mode_ : nullptr;
    for (size_t i = 0; mode != nullptr && i < cfg_->modes.size(); i++) {
      if (cfg_->modes[i].value == *mode)
        picked = static_cast<int>(i);
    }
    return esphelm::hvac::adjusts(cfg_->has_target, cfg_->has_level, picked >= 0,
                                  picked >= 0 ? cfg_->modes[picked].adjusts : esphelm::hvac::Adjusts::NONE);
  }

  Setpoint *current_() {
    switch (adjusts_()) {
      case esphelm::hvac::Adjusts::TARGET:
        return &setpoints_[0];
      case esphelm::hvac::Adjusts::LEVEL:
        return &setpoints_[1];
      default:
        return nullptr;
    }
  }

  void adjust_(int delta) {
    Setpoint *sp = current_();
    if (!usable_() || sp == nullptr) {
      ESP_LOGW(TAG, "Hvac %s: %s ignored (%s)", id_.c_str(), delta > 0 ? "+" : "-",
               sp == nullptr ? "nothing to adjust" : why_not_());
      return;
    }
    if (!sp->editing && !sp->known) {
      ESP_LOGW(TAG, "Hvac %s: %s ignored (%s not known yet)", id_.c_str(), delta > 0 ? "+" : "-",
               sp->cfg->data.path.c_str());
      return;
    }
    const double base = sp->editing ? sp->shown : sp->value;
    sp->shown = esphelm::hvac::step(base, delta, sp->cfg->min, sp->cfg->max, sp->cfg->step, sp->decimals);
    sp->editing = true;
    sp->sent = false;
    sp->failed = false;
    sp->send_at = millis() + HVAC_SEND_DELAY_MS;
    dirty_ = true;
  }

  void send_setpoint_(Setpoint &sp, uint32_t now) {
    const esphelm::units::UnitDef *unit = sp.cfg->data.unit;
    const double si = unit != nullptr ? esphelm::units::from_display(sp.shown, *unit) : sp.shown;
    ESP_LOGI(TAG, "Hvac %s: PUT %s = %g (%g shown)", id_.c_str(), sp.cfg->data.path.c_str(), si, sp.shown);
    sp.sent = true;
    sp.sent_ms = now;
    if (put_)
      put_(sp.cfg->data.path, PutValue{si});
  }

  void press_mode_(size_t i) {
    if (!usable_()) {
      ESP_LOGW(TAG, "Hvac %s: mode %s ignored (%s)", id_.c_str(), cfg_->modes[i].value.c_str(), why_not_());
      return;
    }
    mode_pending_ = static_cast<int>(i);
    mode_since_ = millis();
    mode_failed_ = false;
    dirty_ = true;
    ESP_LOGI(TAG, "Hvac %s: PUT %s = %s", id_.c_str(), cfg_->mode_path.c_str(), cfg_->modes[i].value.c_str());
    if (put_)
      put_(cfg_->mode_path, PutValue{cfg_->modes[i].value});
  }

  void toggled_() {
    if (!usable_()) {
      // Offline: put the switch back where the state is.
      dirty_ = true;
      return;
    }
    power_wanted_ = lv_obj_has_state(sw_, LV_STATE_CHECKED);
    power_pending_ = true;
    power_since_ = millis();
    power_failed_ = false;
    dirty_ = true;
    ESP_LOGI(TAG, "Hvac %s: PUT %s = %s", id_.c_str(), cfg_->power_path.c_str(), power_wanted_ ? "true" : "false");
    if (put_)
      put_(cfg_->power_path, PutValue{power_wanted_});
  }

  std::string unit_suffix_() const {
    const esphelm::units::UnitDef *u = cfg_->temperature.unit;
    return u != nullptr && u->label[0] != '\0' ? std::string(" ") + u->label : std::string();
  }

  /// The widest setpoint text the row may show, for its font.
  std::string sample_() const {
    std::string widest = "88";
    char buf[32];
    for (int k = 0; k < 2; k++) {
      const Setpoint &sp = setpoints_[k];
      if (!(k == 0 ? cfg_->has_target : cfg_->has_level))
        continue;
      for (double v : {sp.cfg->min, sp.cfg->max}) {
        esphelm::hvac::setpoint_text(v, sp.cfg->data.unit ? sp.cfg->data.unit->label : nullptr, sp.decimals, buf,
                                     sizeof(buf));
        if (std::string(buf).size() > widest.size())
          widest = buf;
      }
    }
    return widest;
  }

  void redraw_(uint32_t now) {
    // Power: on / off, "..." while a request waits, "!" when one went unanswered.
    const bool power_live = power_known_ && now - power_ms_ <= stale_ms_;
    const bool shown_on = power_pending_ ? power_wanted_ : power_on_;
    std::string power = power_pending_ ? "..." : !power_live ? "--" : power_on_ ? "On" : "Off";
    if (power_failed_ && !power_pending_)
      power += " !";
    set_text(power_label_, power_shown_, power);
    lv_obj_set_style_text_color(power_label_, power_live && power_on_ ? colors_.accent : colors_.muted, LV_PART_MAIN);
    if (lv_obj_has_state(sw_, LV_STATE_CHECKED) != shown_on) {
      if (shown_on)
        lv_obj_add_state(sw_, LV_STATE_CHECKED);
      else
        lv_obj_remove_state(sw_, LV_STATE_CHECKED);
    }
    if (usable_())
      lv_obj_remove_state(sw_, LV_STATE_DISABLED);
    else
      lv_obj_add_state(sw_, LV_STATE_DISABLED);

    // The status line: the temperature's label and the status text.
    const bool status_live = !status_.empty() && now - status_ms_ <= stale_ms_;
    std::string sub = cfg_->has_temperature ? cfg_->temperature.label : std::string();
    if (status_live)
      sub += (sub.empty() ? "" : " - ") + status_;
    if (!online_ && controls_)
      sub = "offline";
    set_text(sub_label_, sub_shown_, sub);

    // The − / + row.
    Setpoint *sp = current_();
    std::string caption, value;
    bool pending = false;
    if (sp != nullptr) {
      caption = sp == &setpoints_[0] ? "Target" : "Level";
      const bool live = sp->editing || (sp->known && now - sp->ms <= stale_ms_);
      char buf[32];
      if (live) {
        esphelm::hvac::setpoint_text(sp->editing ? sp->shown : sp->value,
                                     sp->cfg->data.unit ? sp->cfg->data.unit->label : nullptr, sp->decimals, buf,
                                     sizeof(buf));
        value = buf;
      } else {
        value = "--";
      }
      if (sp->failed && !sp->editing)
        value += " !";
      pending = sp->editing;
    }
    set_text(set_caption_, set_caption_shown_, caption);
    set_text(set_value_, set_value_shown_, row_shown_ || caption.empty() ? value : caption + " " + value);
    lv_obj_set_style_text_color(set_value_, pending ? colors_.accent : colors_.text, LV_PART_MAIN);
    const bool adjustable = usable_() && sp != nullptr && (sp->known || sp->editing);
    for (Button *b : {&minus_, &plus_}) {
      if (adjustable)
        lv_obj_remove_state(b->obj, LV_STATE_DISABLED);
      else
        lv_obj_add_state(b->obj, LV_STATE_DISABLED);
      lv_obj_set_style_text_color(b->label, adjustable ? colors_.text : colors_.muted, LV_PART_MAIN);
    }

    // Mode buttons: the current one framed, a requested one filled until it is confirmed.
    const bool mode_live = mode_known_ && now - mode_ms_ <= stale_ms_;
    for (size_t i = 0; i < modes_.size(); i++) {
      Button &b = modes_[i];
      const bool current = mode_live && mode_ == cfg_->modes[i].value;
      const bool requested = mode_pending_ == static_cast<int>(i);
      if (usable_())
        lv_obj_remove_state(b.obj, LV_STATE_DISABLED);
      else
        lv_obj_add_state(b.obj, LV_STATE_DISABLED);
      lv_obj_set_style_bg_color(b.obj, requested ? colors_.accent : current ? colors_.tile : colors_.background,
                                LV_PART_MAIN);
      lv_obj_set_style_border_width(b.obj, current ? 2 : 0, LV_PART_MAIN);
      lv_obj_set_style_text_color(b.label, requested ? colors_.background : usable_() ? colors_.text : colors_.muted,
                                  LV_PART_MAIN);
    }
    if (mode_failed_)
      ESP_LOGD(TAG, "Hvac %s: mode request unanswered", id_.c_str());
  }

  std::string id_;
  std::shared_ptr<const esphelm::HvacConfig> cfg_;
  Colors colors_;
  Fonts fonts_;
  lv_obj_t *cell_;
  std::function<void(const std::string &, const PutValue &)> put_;
  std::function<bool()> can_put_;
  uint32_t stale_ms_;

  Binding temp_;
  Setpoint setpoints_[2];  // target, level
  lv_obj_t *caption_, *power_label_, *temp_label_, *sub_label_, *sw_, *set_caption_, *set_value_;
  Button minus_, plus_;
  std::vector<Button> modes_;
  std::vector<std::string> buttons_parts_;
  std::string power_shown_{"--"}, temp_shown_{"--"}, sub_shown_, set_caption_shown_, set_value_shown_{"--"};

  bool controls_{false}, row_shown_{false}, online_{false}, dirty_{true}, stale_seen_{false};
  bool power_known_{false}, power_on_{false}, power_pending_{false}, power_wanted_{false}, power_failed_{false};
  uint32_t power_ms_{0}, power_since_{0};
  std::string mode_;
  bool mode_known_{false}, mode_failed_{false};
  int mode_pending_{-1};
  uint32_t mode_ms_{0}, mode_since_{0};
  std::string status_;
  uint32_t status_ms_{0};
  uint32_t last_draw_ms_{0};
};

std::unique_ptr<Widget> make_hvac_widget(lv_obj_t *cell, const esphelm::Tile &tile, const WidgetEnv &env) {
  return std::make_unique<HvacWidget>(cell, tile, env);
}

}  // namespace esphelm_runtime
}  // namespace esphome

#endif  // USE_ESPHELM_EXTRA_TILES

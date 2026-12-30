#pragma once
// The values of a race timer tile (ADR-0063), for both tile sets: what each renderer shows, from
// the display's RaceTimer (signalk-racer's countdown) and signalk-racer's distance and time to the
// line, time to burn, line bias and line ends. Draws nothing and computes nothing of its own: the
// text is esphelm_race.h's. Main loop only. Memory: six paths and the texts below (each under 24
// bytes).

#include <cmath>
#include <cstdint>
#include <string>
#include <vector>

#include "esphelm_race.h"
#include "esphelm_sizes.h"
#include "race_timer.h"
#include "sailing_values.h"
#include "widget_base.h"

namespace esphome {
namespace esphelm_runtime {

/// How the countdown is coloured: normal, the last minute (warn), the last 10 s (alarm).
enum class RaceUrgency : uint8_t { NORMAL, LAST_MINUTE, LAST_TEN };

class RaceValues : public SailingValuesBase {
 public:
  using Cfg = esphelm::RaceTimerConfig;

  void init(const esphelm::Tile &tile, const WidgetEnv &env, uint32_t now) {
    namespace r = esphelm::race;
    if (tile.race)
      cfg_ = *tile.race;
    timer_ = env.race;
    const std::string numbers[4] = {r::PATH_DISTANCE, r::PATH_TIME_TO_LINE, r::PATH_TIME_TO_BURN, r::PATH_BIAS};
    init_(v_, numbers, env);
    compute_(now);
  }
  void paths(std::vector<std::string> &out) const {
    paths_(v_, out);
    out.push_back(esphelm::race::PATH_BOAT_END);
    out.push_back(esphelm::race::PATH_PIN_END);
  }
  void on_value(const std::string &path, ArduinoJson::JsonVariantConst value, uint32_t now) {
    // The ends: a position, or null when not set (signalk-racer sends them when they change).
    const bool boat = path == esphelm::race::PATH_BOAT_END;
    if (boat || path == esphelm::race::PATH_PIN_END) {
      const bool set = value["latitude"].is<double>() && value["longitude"].is<double>();
      (boat ? has_boat : has_pin) = set;
      dirty_ = true;
      return;
    }
    on_value_(v_, path, value, now);
  }

  /// True when something shown changed: the countdown every second, the rest as values come (at
  /// most every DRAW_INTERVAL_MS, and once a second for stale values) or the timer changes.
  bool due(uint32_t now) {
    if (timer_ == nullptr)
      return false;
    const uint32_t gen = timer_->generation();
    int64_t left = 0;
    const bool has_left = timer_->left_ms(now, left);
    const int64_t second = !has_left ? INT64_MIN + 1 : left > 0 ? (left + 999) / 1000 : -((-left) / 1000);
    const bool all = tick_(now) || gen != generation_;
    if (!all && second == second_)
      return false;
    const std::string before = countdown + caption + line_left + line_right + burn + favoured;
    const RaceUrgency urgency_before = urgency;
    const bool ocs_before = ocs, racer_before = racer;
    if (all)
      compute_(now);
    else
      countdown_(now);
    return before != countdown + caption + line_left + line_right + burn + favoured || urgency != urgency_before ||
           ocs != ocs_before || racer != racer_before;
  }

  esphelm::RaceTimer *timer() const { return timer_; }

  // What to show, after due() (or init()):
  esphelm::race::Phase phase{esphelm::race::Phase::IDLE};
  RaceUrgency urgency{RaceUrgency::NORMAL};
  std::string caption{"Start"};
  std::string countdown{"--:--"};
  std::string line_left, line_right;
  std::string burn{"--"};
  std::string favoured{"--"};
  bool ocs{false};  // on the course side before the gun: the line row in the alarm colour
  bool has_boat{false}, has_pin{false};
  bool racer{false};  // signalk-racer heard: its buttons can work

 protected:
  static constexpr int DISTANCE = 0, TIME_TO_LINE = 1, BURN = 2, BIAS = 3;

  void countdown_(uint32_t now) {
    namespace r = esphelm::race;
    int64_t left = 0;
    const bool has_left = timer_->left_ms(now, left);
    double idle = 0;
    const bool has_idle = timer_->idle_seconds(idle);
    phase = timer_->phase(now);
    second_ = !has_left ? INT64_MIN + 1 : left > 0 ? (left + 999) / 1000 : -((-left) / 1000);
    generation_ = timer_->generation();
    char t[16];
    r::countdown_text(phase, has_left, left, has_idle, idle, t, sizeof(t));
    countdown = t;
    caption = r::caption(phase);
    urgency = phase != r::Phase::COUNTING || !has_left ? RaceUrgency::NORMAL
              : left <= 10000                           ? RaceUrgency::LAST_TEN
              : left <= 60000                           ? RaceUrgency::LAST_MINUTE
                                                        : RaceUrgency::NORMAL;
  }

  void compute_(uint32_t now) {
    namespace r = esphelm::race;
    if (timer_ == nullptr)
      return;
    countdown_(now);
    racer = timer_->heard();
    const r::LineStatus status = !racer                    ? r::LineStatus::NO_RACER
                                 : !has_boat && !has_pin  ? r::LineStatus::PING_BOTH
                                 : !has_boat              ? r::LineStatus::PING_BOAT
                                 : !has_pin               ? r::LineStatus::PING_PIN
                                                          : r::LineStatus::OK;
    const SiValue &d = v_[DISTANCE], &t = v_[TIME_TO_LINE], &b = v_[BURN], &bias = v_[BIAS];
    char left[32], right[32];
    r::line_texts(status, phase, d.fresh(now), d.si, t.fresh(now), t.si, *cfg_.distance_unit, left, right,
                  sizeof(left));
    line_left = left;
    line_right = right;
    ocs = r::ocs(status, phase, d.fresh(now), d.si);
    char bt[24];
    r::burn_text(phase, b.fresh(now), b.si, bt, sizeof(bt));
    burn = bt;
    char fv[32];
    r::favoured_text(status == r::LineStatus::OK && bias.fresh(now), bias.si, *cfg_.distance_unit, fv, sizeof(fv));
    favoured = fv;
  }

  Cfg cfg_;
  esphelm::RaceTimer *timer_{nullptr};
  SiValue v_[4];
  uint32_t generation_{~0u};
  int64_t second_{INT64_MIN};
};

/// The race timer's rows for a w x h content box from the display's full fonts (esphelm_race.h
/// rows()); `font` is the rows' font.
inline esphelm::race::Rows race_rows(const Fonts &fonts, int32_t w, int32_t h, const bool *want,
                                     const lv_font_t *&font) {
  int lines[Fonts::MAX_LADDER];
  const lv_font_t *by_line[Fonts::MAX_LADDER];
  int count = 0;
  for (uint8_t i = 0; i < fonts.count; i++) {
    if (!fonts.digits[i]) {
      lines[count] = line_height(fonts.ladder[i]);
      by_line[count++] = fonts.ladder[i];
    }
  }
  const auto rows = esphelm::race::rows(w, h, lines, count, want);
  font = fonts.small;
  for (int i = 0; i < count; i++) {
    if (lines[i] == rows.line)
      font = by_line[i];
  }
  return rows;
}

}  // namespace esphelm_runtime
}  // namespace esphome

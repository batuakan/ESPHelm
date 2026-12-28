#pragma once
// The values of performance and tack tiles (ADR-0062), for both tile sets: what each renderer
// shows, from the tile's paths. Draws nothing. Main loop only. The maths and text are
// esphelm_sailing.h's.

#include <cmath>
#include <limits>
#include <string>
#include <vector>

#include "esphelm_sailing.h"
#include "widget_base.h"

namespace esphome {
namespace esphelm_runtime {

/// A number from one path, in SI, and when it came.
struct SiValue {
  std::string path;
  uint32_t stale_ms{0}, last_ms{0};
  bool has{false};
  double si{0};
  bool set(ArduinoJson::JsonVariantConst v, uint32_t now) {
    has = !v.is<bool>() && v.is<double>() && std::isfinite(v.as<double>());
    si = has ? v.as<double>() : 0;
    last_ms = now;
    return true;
  }
  bool fresh(uint32_t now) const { return has && now - last_ms <= stale_ms; }
};

/// Redraws at most every DRAW_INTERVAL_MS after a value came, and once a second for stale values;
/// due() is true when a text changed.
class SailingValuesBase {
 protected:
  template<size_t N> void init_(SiValue (&v)[N], const std::string *paths, const WidgetEnv &env) {
    for (size_t i = 0; i < N; i++) {
      v[i].path = paths[i];
      v[i].stale_ms = env.default_stale_ms;
    }
  }
  template<size_t N> static void paths_(const SiValue (&v)[N], std::vector<std::string> &out) {
    for (const auto &x : v) {
      if (!x.path.empty())
        out.push_back(x.path);
    }
  }
  template<size_t N> bool on_value_(SiValue (&v)[N], const std::string &path, ArduinoJson::JsonVariantConst value,
                                    uint32_t now) {
    bool hit = false;
    for (auto &x : v) {
      if (x.path == path)
        hit = x.set(value, now);
    }
    dirty_ |= hit;
    return hit;
  }
  /// Whether to compute now.
  bool tick_(uint32_t now) {
    if ((dirty_ && now - draw_ms_ >= DRAW_INTERVAL_MS) || now - check_ms_ >= 1000) {
      dirty_ = false;
      draw_ms_ = check_ms_ = now;
      return true;
    }
    return false;
  }
  bool dirty_{true};
  uint32_t draw_ms_{0}, check_ms_{0};
};

/// What a performance tile shows.
class PerformanceValues : public SailingValuesBase {
 public:
  using Cfg = esphelm::PerformanceConfig;

  void init(const esphelm::Tile &tile, const WidgetEnv &env, uint32_t now) {
    if (tile.performance)
      cfg_ = *tile.performance;
    init_(v_, cfg_.paths, env);
    zones_ = tile.zones;
    if (zones_.empty()) {
      const double inf = std::numeric_limits<double>::infinity();
      zones_.push_back({-inf, esphelm::sailing::DEFAULT_ALARM_BELOW, esphelm::ZoneState::ALARM});
      zones_.push_back(
          {esphelm::sailing::DEFAULT_ALARM_BELOW, esphelm::sailing::DEFAULT_WARN_BELOW, esphelm::ZoneState::WARN});
    }
    caption = tile.data.label.empty() ? "Polar" : tile.data.label;
    compute_(now);
  }
  void paths(std::vector<std::string> &out) const { paths_(v_, out); }
  void on_value(const std::string &path, ArduinoJson::JsonVariantConst v, uint32_t now) { on_value_(v_, path, v, now); }
  /// True when a text changed.
  bool due(uint32_t now) {
    if (!tick_(now))
      return false;
    const std::string before = percent + speed + speed_target + vmg + vmg_target + angle + angle_target + hint;
    const bool live_before = live;
    compute_(now);
    return live != live_before || before != percent + speed + speed_target + vmg + vmg_target + angle + angle_target + hint;
  }

  // What to show, after due() (or init()):
  std::string caption;
  bool live{false};      // the % is known
  double percent_value{0};
  double fraction{0};    // the bar, 0..1 of 100 %
  std::string percent;   // "97%", "--%"
  std::string speed, speed_target, vmg, vmg_target, angle, angle_target, hint;
  esphelm::sailing::Steer steer{esphelm::sailing::Steer::NONE};
  /// The %'s zone, when it is known and in one.
  bool zone(esphelm::ZoneState &out) const { return live && esphelm::value_zone_state(percent_value, zones_, out); }

 private:
  std::string target_(const SiValue &t, uint32_t now) const {
    char buf[16];
    if (!t.fresh(now))
      return cfg_.speed_unit->label;
    esphelm::sailing::speed_text(true, t.si, *cfg_.speed_unit, buf, sizeof(buf));
    return std::string("tgt ") + buf + " " + cfg_.speed_unit->label;
  }
  void compute_(uint32_t now) {
    namespace s = esphelm::sailing;
    const SiValue &ratio = v_[Cfg::RATIO], &polar = v_[Cfg::POLAR_SPEED], &sp = v_[Cfg::SPEED],
                  &vmgv = v_[Cfg::VMG], &twa = v_[Cfg::TWA], &ta = v_[Cfg::TARGET_ANGLE];
    char buf[16];
    live = s::polar_percent(ratio.fresh(now), ratio.si, sp.fresh(now), sp.si, polar.fresh(now), polar.si,
                            percent_value);
    s::percent_text(live, percent_value, buf, sizeof(buf));
    percent = buf;
    fraction = live ? std::min(1.0, std::max(0.0, percent_value / 100.0)) : 0;
    s::speed_text(sp.fresh(now), sp.si, *cfg_.speed_unit, buf, sizeof(buf));
    speed = std::string("STW ") + buf;
    speed_target = target_(v_[Cfg::TARGET_SPEED], now);
    // VMG: SignalK's, else from the speed and the true wind angle.
    bool has_vmg = vmgv.fresh(now);
    double vmg_si = vmgv.si;
    if (!has_vmg && sp.fresh(now) && twa.fresh(now)) {
      has_vmg = true;
      vmg_si = s::fallback_vmg(sp.si, twa.si);
    }
    s::speed_text(has_vmg, vmg_si, *cfg_.speed_unit, buf, sizeof(buf));
    vmg = std::string("VMG ") + buf;
    vmg_target = target_(v_[Cfg::TARGET_VMG], now);
    const double deg = 180.0 / M_PI;
    s::angle_text(twa.fresh(now), twa.si * deg, buf, sizeof(buf));
    angle = std::string("TWA ") + buf;
    if (ta.fresh(now)) {
      s::angle_text(true, ta.si * deg, buf, sizeof(buf));
      angle_target = std::string("tgt ") + buf;
    } else {
      angle_target.clear();
    }
    steer = s::steer_hint(twa.fresh(now), twa.si * deg, ta.fresh(now), ta.si * deg);
    hint = s::steer_text(steer);
  }

  Cfg cfg_;
  SiValue v_[Cfg::PATHS];
  std::vector<esphelm::Zone> zones_;
};

/// What a tack tile shows.
class TackValues : public SailingValuesBase {
 public:
  using Cfg = esphelm::TackConfig;

  void init(const esphelm::Tile &tile, const WidgetEnv &env, uint32_t now) {
    if (tile.tack)
      cfg_ = *tile.tack;
    init_(v_, cfg_.paths, env);
    compute_(now);
  }
  void paths(std::vector<std::string> &out) const { paths_(v_, out); }
  void on_value(const std::string &path, ArduinoJson::JsonVariantConst v, uint32_t now) { on_value_(v_, path, v, now); }
  bool due(uint32_t now) {
    if (!tick_(now))
      return false;
    const std::string before = caption + heading + advice + advice_right + after + mark + mark_bearing;
    const bool now_before = tack_now;
    compute_(now);
    return tack_now != now_before || before != caption + heading + advice + advice_right + after + mark + mark_bearing;
  }

  // What to show, after due() (or init()):
  std::string caption{"After tack"};
  std::string heading{"--"};  // "312°"
  std::string advice, advice_right, after, mark, mark_bearing;
  bool live{false};      // the heading after the tack is known
  bool tack_now{false};  // "Tack now" / "Gybe now": the advice row stands out

 private:
  void compute_(uint32_t now) {
    namespace s = esphelm::sailing;
    const double deg = 180.0 / M_PI;
    const SiValue &hdg = v_[Cfg::HEADING], &twd = v_[Cfg::TRUE_DIRECTION], &beat = v_[Cfg::BEAT],
                  &gybe = v_[Cfg::GYBE], &brg = v_[Cfg::BEARING], &dist = v_[Cfg::DISTANCE], &sog = v_[Cfg::SOG];
    char buf[40], right[40];
    tack_now = false;
    advice_right.clear();
    after.clear();
    mark.clear();
    mark_bearing.clear();
    live = hdg.fresh(now) && twd.fresh(now);
    if (!live) {
      caption = "After tack";
      heading = "--";
      advice = "--";
      return;
    }
    const auto h = s::tack_headings(twd.si * deg, hdg.si * deg, beat.fresh(now), beat.si * deg, gybe.fresh(now),
                                    gybe.si * deg, cfg_.fixed_beat, cfg_.fixed_gybe);
    caption = s::tack_caption(h.upwind);
    s::heading_text(true, h.next, buf, sizeof(buf));
    heading = buf;
    if (!brg.fresh(now) || !dist.fresh(now) || !(dist.si > 0)) {
      advice = "No waypoint";
      return;
    }
    double a, b;
    s::layline_legs(brg.si * deg, dist.si, h.current, h.next, a, b);
    const auto adv = s::tack_advice(a, b, sog.fresh(now), sog.si);
    s::advice_texts(adv, h.upwind, *cfg_.distance_unit, buf, right, sizeof(buf));
    advice = buf;
    advice_right = right;
    tack_now = adv.state == s::TackState::NOW;
    s::after_text(adv, h.starboard, *cfg_.distance_unit, buf, sizeof(buf));
    after = buf;
    s::distance_text(dist.si, *cfg_.distance_unit, buf, sizeof(buf));
    mark = std::string("Mark ") + buf;
    s::heading_text(true, brg.si * deg, buf, sizeof(buf));
    mark_bearing = buf;
  }

  Cfg cfg_;
  SiValue v_[Cfg::PATHS];
};

/// The rows of a performance or tack tile in `fonts` (full fonts only) for a w x h content box;
/// `font` is set to the rows' font.
inline esphelm::sailing::Rows sailing_rows(const Fonts &fonts, int32_t w, int32_t h, const bool *want,
                                           const int *drop, int n, const lv_font_t *&font) {
  int lines[Fonts::MAX_LADDER];
  const lv_font_t *by_line[Fonts::MAX_LADDER];
  int count = 0;
  for (uint8_t i = 0; i < fonts.count; i++) {
    if (!fonts.digits[i]) {
      lines[count] = line_height(fonts.ladder[i]);
      by_line[count++] = fonts.ladder[i];
    }
  }
  const auto rows = esphelm::sailing::rows(w, h, lines, count, want, drop, n);
  font = fonts.small;
  for (int i = 0; i < count; i++) {
    if (lines[i] == rows.line)
      font = by_line[i];
  }
  return rows;
}

}  // namespace esphelm_runtime
}  // namespace esphome

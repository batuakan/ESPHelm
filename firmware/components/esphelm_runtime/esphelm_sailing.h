#pragma once
// Performance and tack tiles (ADR-0062): their maths, text and rows. Mirrors
// packages/schema/src/sailing.ts; packages/schema/fixtures/sailing.cases.json proves they agree.
// Degrees, metres and m/s unless a unit is named. No ESPHome or LVGL dependencies.

#include <cmath>
#include <cstdio>
#include <cstring>

#include "esphelm_battery.h"
#include "esphelm_sizes.h"
#include "esphelm_units.h"
#include "esphelm_wind_rose.h"

namespace esphelm {
namespace sailing {

/// Rounded half up, as Math.floor(v + 0.5) in sailing.ts.
inline int round_half_up(double v) { return static_cast<int>(std::floor(v + 0.5)); }

// --- Performance tile ---------------------------------------------------------------------------

/// A performance tile's zones when it has none (PERFORMANCE_ZONES): alarm under this %, warn under
/// the next.
inline constexpr double DEFAULT_ALARM_BELOW = 85.0;
inline constexpr double DEFAULT_WARN_BELOW = 95.0;

/// The boat speed as a % of the polar into `out`: SignalK's ratio when known, else speed / polar
/// speed. False when neither is known or the result is not from 0 to 999.
inline bool polar_percent(bool has_ratio, double ratio, bool has_speed, double speed, bool has_polar, double polar,
                          double &out) {
  double p;
  if (has_ratio && std::isfinite(ratio))
    p = ratio * 100.0;
  else if (has_speed && has_polar && std::isfinite(speed) && std::isfinite(polar) && polar > 0)
    p = speed / polar * 100.0;
  else
    return false;
  if (!(p >= 0.0 && p <= 999.0))
    return false;
  out = p;
  return true;
}

/// "97%", or "--%" when unknown (`out` at least 16 bytes).
inline void percent_text(bool has, double p, char *out, size_t n) {
  if (has)
    std::snprintf(out, n, "%d%%", round_half_up(p));
  else
    std::snprintf(out, n, "--%%");
}

/// VMG from the speed through water and the true wind angle in radians.
inline double fallback_vmg(double speed, double twa_rad) { return speed * std::cos(twa_rad); }

enum class Steer : int8_t { NONE, UP, DOWN };

/// Which way to steer to reach the target true wind angle: heading up lowers |TWA|.
inline Steer steer_hint(bool has_twa, double twa, bool has_target, double target) {
  if (!has_twa || !has_target || !std::isfinite(twa) || !std::isfinite(target))
    return Steer::NONE;
  const double t = std::fabs(target), a = std::fabs(twa);
  if (!(t > 0.0 && t < 180.0) || a > 180.0)
    return Steer::NONE;
  if (a > t + sizes::SAILING_DEADBAND)
    return Steer::UP;
  if (a < t - sizes::SAILING_DEADBAND)
    return Steer::DOWN;
  return Steer::NONE;
}

inline const char *steer_text(Steer s) { return s == Steer::UP ? "Head up" : s == Steer::DOWN ? "Bear away" : ""; }

/// A speed (m/s) in `unit` with one decimal, "--" when unknown (`out` at least 16 bytes).
inline void speed_text(bool has, double si, const units::UnitDef &unit, char *out, size_t n) {
  if (has && std::isfinite(si))
    std::snprintf(out, n, "%.1f", units::to_display(si, unit));
  else
    std::snprintf(out, n, "--");
}

/// An angle's size in whole degrees, "--" when unknown: "44°".
inline void angle_text(bool has, double deg, char *out, size_t n) {
  if (has && std::isfinite(deg) && std::fabs(deg) <= 360.0)
    std::snprintf(out, n, "%d\xC2\xB0", round_half_up(std::fabs(deg)));
  else
    std::snprintf(out, n, "--");
}

// --- Tack tile ----------------------------------------------------------------------------------

struct TackHeadings {
  bool upwind{true};
  bool starboard{true};
  double angle{0};
  double current{0}, next{0};
};

/// The headings on both tacks from the true wind direction and the heading (the rose's laylines).
inline TackHeadings tack_headings(double twd, double heading, bool beat_known, double beat, bool gybe_known,
                                  double gybe, int fixed_beat = sizes::WIND_ROSE_BEAT_FIXED,
                                  int fixed_gybe = sizes::WIND_ROSE_GYBE_FIXED) {
  const auto l = wind_rose::laylines(twd, heading, beat_known, beat, gybe_known, gybe, fixed_beat, fixed_gybe);
  TackHeadings t;
  t.upwind = l.upwind;
  t.starboard = wind_rose::true_wind_angle(twd, heading) >= 0.0;
  t.angle = l.angle;
  t.current = wind_rose::norm(t.starboard ? twd - l.angle : twd + l.angle);
  t.next = wind_rose::norm(t.starboard ? twd + l.angle : twd - l.angle);
  return t;
}

/// The way to the mark split into a leg on `current` and one on `next`, metres (laylineLegs()).
inline void layline_legs(double bearing, double distance, double current, double next, double &a, double &b) {
  const double r = M_PI / 180.0;
  const double s = std::sin((current - next) * r);
  a = distance * std::sin((bearing - next) * r) / s;
  b = distance * std::sin((current - bearing) * r) / s;
}

enum class TackState : int8_t { SAIL, LAYING, NOW, OFF };

struct TackAdvice {
  TackState state{TackState::OFF};
  double to_layline{0}, after{0};
  bool has_seconds{false};
  double seconds{0};
};

/// What to do from the legs and the speed over ground (tackAdvice()).
inline TackAdvice tack_advice(double a, double b, bool has_sog, double sog) {
  TackAdvice t;
  if (a < 0 && b < 0) {
    t.state = TackState::OFF;
    return t;
  }
  if (b < 0) {
    t.state = TackState::LAYING;
    return t;
  }
  if (a < 0) {
    t.state = TackState::NOW;
    return t;
  }
  t.has_seconds = has_sog && std::isfinite(sog) && sog >= sizes::SAILING_MIN_SPEED;
  if (t.has_seconds) {
    t.seconds = a / sog;
    if (t.seconds <= sizes::SAILING_NOW_SECONDS) {
      t.state = TackState::NOW;
      t.has_seconds = false;
      t.seconds = 0;
      return t;
    }
  }
  t.state = TackState::SAIL;
  t.to_layline = a;
  t.after = b;
  return t;
}

/// A compass heading as three digits: "015°", "--" when unknown (`out` at least 16 bytes).
inline void heading_text(bool has, double deg, char *out, size_t n) {
  if (has && std::isfinite(deg))
    std::snprintf(out, n, "%03d\xC2\xB0", round_half_up(wind_rose::norm(deg)) % 360);
  else
    std::snprintf(out, n, "--");
}

/// A distance (metres) in `unit`: two decimals under 1, one under 100, else none (`out` 24 bytes).
inline void distance_text(double m, const units::UnitDef &unit, char *out, size_t n) {
  double v = units::to_display(m, unit);
  if (!(v > 0))
    v = 0;
  const int d = v < 1 ? 2 : v < 100 ? 1 : 0;
  std::snprintf(out, n, "%.*f %s", d, v, unit.label);
}

inline const char *tack_caption(bool upwind) { return upwind ? "After tack" : "After gybe"; }

/// The advice row's left and right texts (adviceTexts(); each at least 40 bytes).
inline void advice_texts(const TackAdvice &a, bool upwind, const units::UnitDef &unit, char *left, char *right,
                         size_t n) {
  right[0] = '\0';
  switch (a.state) {
    case TackState::SAIL: {
      char d[24];
      distance_text(a.to_layline, unit, d, sizeof(d));
      std::snprintf(left, n, "Layline %s", d);
      battery::time_left(a.has_seconds, a.seconds, right, n);
      break;
    }
    case TackState::LAYING:
      std::snprintf(left, n, "Laying the mark");
      break;
    case TackState::NOW:
      std::snprintf(left, n, "%s", upwind ? "Tack now" : "Gybe now");
      break;
    default:
      std::snprintf(left, n, "%s", upwind ? "Mark downwind" : "Mark upwind");
  }
}

/// The leg after the tack: "then 2.1 nm on port" (afterText(); `out` at least 40 bytes).
inline void after_text(const TackAdvice &a, bool starboard, const units::UnitDef &unit, char *out, size_t n) {
  out[0] = '\0';
  if (a.state != TackState::SAIL)
    return;
  char d[24];
  distance_text(a.after, unit, d, sizeof(d));
  std::snprintf(out, n, "then %s on %s", d, starboard ? "port" : "stbd");
}

// --- Rows ---------------------------------------------------------------------------------------

/// Performance rows (PERFORMANCE_ROWS) and the order they are dropped in (PERFORMANCE_DROP).
enum PerformanceRow { PERF_CAPTION, PERF_SPEED, PERF_VMG, PERF_ANGLE, PERF_HINT, PERF_ROWS };
inline constexpr int PERFORMANCE_DROP[PERF_ROWS] = {PERF_VMG, PERF_HINT, PERF_ANGLE, PERF_SPEED, PERF_CAPTION};
/// Tack rows (TACK_ROWS) and their drop order (TACK_DROP).
enum TackRow { TACK_CAPTION, TACK_ADVICE, TACK_AFTER, TACK_MARK, TACK_ROWS };
inline constexpr int TACK_DROP[TACK_ROWS] = {TACK_MARK, TACK_AFTER, TACK_CAPTION, TACK_ADVICE};

static constexpr int MAX_ROWS = 5;

/// Which rows show (sailingRows()), in device pixels.
struct Rows {
  int line{0};
  bool show[MAX_ROWS]{};
  int top{0}, height{0};
};

/// Rows for a `width` x `height` content box, the full fonts' line heights `ladder` (`count`, any
/// order), the `n` rows wanted and their drop order. Row 0 sits above the band.
inline Rows rows(int width, int height, const int *ladder, int count, const bool *want, const int *drop, int n) {
  Rows r;
  int smallest = 0;
  for (int i = 0; i < count; i++) {
    if (smallest == 0 || ladder[i] < smallest)
      smallest = ladder[i];
  }
  r.line = smallest;
  for (int i = 0; i < count; i++) {
    const int l = ladder[i];
    if (l > r.line && l * 100 <= height * sizes::SAILING_LINE_PERCENT && l * sizes::SAILING_LINE_WIDTHS <= width)
      r.line = l;
  }
  int shown = 0;
  for (int i = 0; i < n && i < MAX_ROWS; i++) {
    r.show[i] = want[i];
    shown += want[i] ? 1 : 0;
  }
  for (int k = 0; k < n && k < MAX_ROWS; k++) {
    if (height - shown * r.line >= sizes::SAILING_MIN_BODY)
      break;
    if (r.show[drop[k]]) {
      r.show[drop[k]] = false;
      shown--;
    }
  }
  r.top = r.show[0] ? r.line : 0;
  r.height = height - shown * r.line;
  return r;
}

}  // namespace sailing
}  // namespace esphelm

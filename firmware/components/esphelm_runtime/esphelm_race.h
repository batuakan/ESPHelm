#pragma once
// Race start timer (ADR-0063): its countdown, beeps, text and rows. Mirrors
// packages/schema/src/race.ts; packages/schema/fixtures/race.cases.json proves they agree. The
// timer and the start line are the signalk-racer plugin's (navigation.racing.*): the display only
// shows its values. Milliseconds or seconds as named, metres. No ESPHome or LVGL dependencies.
//
// The countdown is kept as the time left to the gun, `left_ms`: above zero it counts down, at or
// below zero the race is on and -left_ms is the race time.

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>

#include "esphelm_sizes.h"
#include "esphelm_units.h"

namespace esphelm {
namespace race {

/// signalk-racer's paths (race.ts RACE_PATHS) and PUT handlers (RACE_PUTS).
inline constexpr const char *PATH_TIME_TO_START = "navigation.racing.timeToStart";
inline constexpr const char *PATH_START_TIME = "navigation.racing.startTime";
inline constexpr const char *PATH_DISTANCE = "navigation.racing.distanceStartline";
inline constexpr const char *PATH_TIME_TO_LINE = "navigation.racing.timeToLine";
inline constexpr const char *PATH_TIME_TO_BURN = "navigation.racing.timeToBurn";
inline constexpr const char *PATH_BIAS = "navigation.racing.stbLineBias";
inline constexpr const char *PATH_BOAT_END = "navigation.racing.startLineStb";
inline constexpr const char *PATH_PIN_END = "navigation.racing.startLinePort";
inline constexpr const char *PUT_START_TIME = "navigation.racing.setStartTime";
inline constexpr const char *PUT_START_LINE = "navigation.racing.setStartLine";

/// Rounded half up, as Math.floor(v + 0.5) in race.ts.
inline int64_t round_half_up(double v) { return static_cast<int64_t>(std::floor(v + 0.5)); }

// --- Countdown ----------------------------------------------------------------------------------

enum class Phase : uint8_t { IDLE, COUNTING, RACING };

/// Whole seconds as "4:59", from an hour "1:04:12"; negative counts as zero, and the text stops at
/// 99:59:59 (`out` >= 16 bytes).
inline void clock_text(double seconds, char *out, size_t n) {
  double f = std::floor(seconds);
  if (!(f > 0))
    f = 0;
  if (f > 359999)
    f = 359999;
  const int s = static_cast<int>(f);
  const int h = s / 3600, m = (s % 3600) / 60, ss = s % 60;
  if (h > 0)
    std::snprintf(out, n, "%d:%02d:%02d", h % 100, m % 60, ss % 60);
  else
    std::snprintf(out, n, "%d:%02d", m % 60, ss % 60);
}

/// The big text: idle signalk-racer's countdown length, counting the seconds left rounded up, racing
/// the race time rounded down; "--:--" when unknown (race.ts countdownText).
inline void countdown_text(Phase phase, bool has_left, int64_t left_ms, bool has_idle, double idle_seconds, char *out,
                           size_t n) {
  if (phase == Phase::IDLE ? !has_idle : !has_left)
    std::snprintf(out, n, "--:--");
  else if (phase == Phase::IDLE)
    clock_text(idle_seconds, out, n);
  else if (phase == Phase::COUNTING)
    clock_text(std::ceil(left_ms / 1000.0), out, n);
  else
    clock_text(std::floor(-left_ms / 1000.0), out, n);
}

inline const char *caption(Phase phase) {
  return phase == Phase::IDLE ? "Start" : phase == Phase::COUNTING ? "Start in" : "Racing";
}

enum class Beep : uint8_t { NONE, SHORT, LONG, GUN };

/// floor(a / b) for b > 0, also for negative a (C++ division truncates).
inline int64_t floor_div(int64_t a, int64_t b) { return a >= 0 ? a / b : -((-a + b - 1) / b); }

/// The beep due as the time left went from `prev_ms` to `left_ms` (race.ts raceBeep).
inline Beep beep(int64_t prev_ms, int64_t left_ms) {
  if (!(prev_ms > left_ms))
    return Beep::NONE;
  if (prev_ms > 0 && left_ms <= 0)
    return Beep::GUN;
  if (left_ms <= 0)
    return Beep::NONE;
  auto crossed = [&](int64_t step) { return floor_div(prev_ms - 1, step) > floor_div(left_ms - 1, step); };
  if (crossed(60000))
    return Beep::LONG;
  if (left_ms <= 60000 && crossed(10000))
    return Beep::SHORT;
  if (left_ms <= 10000 && crossed(1000))
    return Beep::SHORT;
  return Beep::NONE;
}

// --- Text ---------------------------------------------------------------------------------------

/// "84 m", "276 ft": whole units.
inline void distance_text(double m, const units::UnitDef &unit, char *out, size_t n) {
  double v = units::to_display(m, unit);
  if (v < 0)
    v = 0;
  std::snprintf(out, n, "%lld %s", static_cast<long long>(round_half_up(v)), unit.label);
}

enum class LineStatus : uint8_t { NO_RACER, PING_BOTH, PING_BOAT, PING_PIN, OK };

/// The line row's left and right texts from signalk-racer's distance to the line (negative on the
/// course side) and time to it (race.ts lineTexts); each buffer `n` bytes (>= 32).
inline void line_texts(LineStatus status, Phase phase, bool has_distance, double distance, bool has_seconds,
                       double seconds, const units::UnitDef &unit, char *left, char *right, size_t n) {
  right[0] = '\0';
  switch (status) {
    case LineStatus::NO_RACER:
      std::snprintf(left, n, "No signalk-racer");
      return;
    case LineStatus::PING_BOTH:
      std::snprintf(left, n, "Ping both ends");
      return;
    case LineStatus::PING_BOAT:
      std::snprintf(left, n, "Ping boat end");
      return;
    case LineStatus::PING_PIN:
      std::snprintf(left, n, "Ping pin end");
      return;
    default:
      break;
  }
  if (!has_distance) {
    std::snprintf(left, n, "Line");
    std::snprintf(right, n, "--");
    return;
  }
  const bool ocs = distance < 0 && phase != Phase::RACING;
  char d[24];
  distance_text(std::fabs(distance), unit, d, sizeof(d));
  std::snprintf(left, n, "%s %s", ocs ? "OCS" : "Line", d);
  if (has_seconds)
    clock_text(static_cast<double>(round_half_up(seconds)), right, n);
}

/// True when the line row shows OCS (race.ts raceOcs).
inline bool ocs(LineStatus status, Phase phase, bool has_distance, double distance) {
  return status == LineStatus::OK && has_distance && distance < 0 && phase != Phase::RACING;
}

/// signalk-racer's time to burn while counting: "+2:37", "-0:12" when late, "--" when unknown or not
/// counting (race.ts burnText); `out` >= 24 bytes.
inline void burn_text(Phase phase, bool has_seconds, double seconds, char *out, size_t n) {
  if (!has_seconds || phase != Phase::COUNTING) {
    std::snprintf(out, n, "--");
    return;
  }
  const int64_t burn = round_half_up(seconds);
  char t[16];
  clock_text(static_cast<double>(burn < 0 ? -burn : burn), t, sizeof(t));
  std::snprintf(out, n, "%s%s", burn < 0 ? "-" : "+", t);
}

/// signalk-racer's line bias for the boat (starboard) end in metres: "Boat +4 m", "Pin +12 m",
/// "Square" when it rounds to nothing in the unit, "--" when unknown (race.ts favouredText).
inline void favoured_text(bool has_bias, double bias, const units::UnitDef &unit, char *out, size_t n) {
  if (!has_bias) {
    std::snprintf(out, n, "--");
    return;
  }
  if (round_half_up(units::to_display(std::fabs(bias), unit)) == 0) {
    std::snprintf(out, n, "Square");
    return;
  }
  char d[24];
  distance_text(std::fabs(bias), unit, d, sizeof(d));
  std::snprintf(out, n, "%s +%s", bias > 0 ? "Boat" : "Pin", d);
}

// --- Rows ---------------------------------------------------------------------------------------

/// RACE_ROWS in race.ts.
enum Row { ROW_CAPTION, ROW_CONTROLS, ROW_LINE, ROW_BURN, ROW_FAVOURED, ROW_PINGS, ROWS };
inline constexpr int DROP[] = {ROW_PINGS, ROW_FAVOURED, ROW_BURN, ROW_LINE, ROW_CAPTION};
inline constexpr bool is_button_row(int i) { return i == ROW_CONTROLS || i == ROW_PINGS; }

struct Rows {
  int line{0};
  int button{0};
  bool show[ROWS]{};
  int top{0};
  int height{0};
};

/// Rows for a `width` x `height` content box with the full fonts' line heights (race.ts raceRows).
inline Rows rows(int width, int height, const int *ladder, int count, const bool *want) {
  Rows r;
  int smallest = 0;
  for (int i = 0; i < count; i++) {
    if (smallest == 0 || ladder[i] < smallest)
      smallest = ladder[i];
  }
  r.line = smallest;
  for (int i = 0; i < count; i++) {
    const int l = ladder[i];
    if (l > r.line && l * 100 <= height * sizes::RACE_LINE_PERCENT && l * sizes::RACE_LINE_WIDTHS <= width)
      r.line = l;
  }
  const int b = static_cast<int>(round_half_up(r.line * sizes::RACE_BUTTON_LINES / 10.0));
  r.button = b > sizes::RACE_MIN_BUTTON ? b : sizes::RACE_MIN_BUTTON;
  for (int i = 0; i < ROWS; i++)
    r.show[i] = want[i];
  r.show[ROW_CONTROLS] = true;
  auto used = [&]() {
    int sum = 0;
    for (int i = 0; i < ROWS; i++) {
      if (r.show[i])
        sum += is_button_row(i) ? r.button : r.line;
    }
    return sum;
  };
  for (int k : DROP) {
    if (height - used() >= sizes::RACE_MIN_BODY)
      break;
    r.show[k] = false;
  }
  r.top = r.show[ROW_CAPTION] ? r.line : 0;
  r.height = height - used();
  return r;
}

}  // namespace race
}  // namespace esphelm

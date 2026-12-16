// Forecast tile text and layout (ADR-0055), mirroring packages/schema/src/forecast.ts, and the
// days the display keeps; fixtures/forecast.cases.json proves they agree (forecast.cpp.test.ts).
// No LVGL or JSON in here (forecast_parse.h reads the plugin's answer).
#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>

#include "esphelm_clock.h"
#include "esphelm_sizes.h"
#include "esphelm_weather.h"
#include "esphelm_weather_shapes.h"

namespace esphelm {
namespace forecast {

/// One day as the display keeps it: SI values, NAN when unknown.
struct Day {
  char date[11]{};  // "YYYY-MM-DD"
  int8_t icon{weather_shapes::NONE};
  char text[weather::DESCRIPTION_MAX + 1]{};
  float low{NAN}, high{NAN}, wind{NAN}, gust{NAN}, dir{NAN}, rain{NAN};
};

/// The last answer: fixed arrays, no allocation when it is replaced.
struct Data {
  int64_t updated{0};  // UTC seconds; 0 when unknown
  uint8_t count{0};
  Day days[sizes::FORECAST_MAX_DAYS];
};

/// The answer the display shows, and a count that changes with it (tiles redraw on a change).
struct Store {
  Data data;
  uint32_t version{0};
  void set(const Data &d) {
    this->data = d;
    this->version++;
  }
};

/// A forecast date ("YYYY-MM-DD") as days since 1970-01-01; false when it is not one.
inline bool date_days(const char *date, int64_t &out) {
  if (date == nullptr || std::strlen(date) != 10 || date[4] != '-' || date[7] != '-')
    return false;
  for (int i : {0, 1, 2, 3, 5, 6, 8, 9})
    if (date[i] < '0' || date[i] > '9')
      return false;
  const int y = (date[0] - '0') * 1000 + (date[1] - '0') * 100 + (date[2] - '0') * 10 + (date[3] - '0');
  const int m = (date[5] - '0') * 10 + (date[6] - '0');
  const int d = (date[8] - '0') * 10 + (date[9] - '0');
  if (m < 1 || m > 12 || d < 1 || d > 31)
    return false;
  out = wallclock::days_from_civil(y, m, d);
  return true;
}

/// "Today" when `date` is `today` (local days; has_today false while there is no clock), else
/// its weekday ("Mon"); "" when the date isn't one.
inline const char *weekday_text(const char *date, int64_t today, bool has_today) {
  static const char *const WEEKDAYS[] = {"Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"};
  int64_t days;
  if (!date_days(date, days))
    return "";
  if (has_today && days == today)
    return "Today";
  return WEEKDAYS[wallclock::weekday(days)];
}

/// "8°/3°", high first; "--" for an unknown one, "--" when neither.
inline std::string temps(const std::string &high, const std::string &low, const char *unit) {
  if (high.empty() && low.empty())
    return "--";
  const std::string u = weather::short_unit(unit);
  return (high.empty() ? std::string("--") : high + u) + "/" + (low.empty() ? std::string("--") : low + u);
}

/// Precipitation from metres: "0 mm", "2.4 mm", "12 mm"; "" when not finite.
inline std::string rain(double m) {
  if (!std::isfinite(m))
    return "";
  const double mm = std::max(0.0, m * 1000);
  if (mm < 0.05)
    return "0 mm";
  char buf[24];
  std::snprintf(buf, sizeof(buf), mm < 9.95 ? "%.1f mm" : "%.0f mm", mm);
  return buf;
}

/// "12-18 kn", the speed to the gust; "12 kn" without a gust above the speed; "" without a speed.
inline std::string wind(const std::string &speed, const std::string &gust, const char *unit) {
  if (speed.empty())
    return "";
  std::string s = speed;
  if (!gust.empty() && std::atof(gust.c_str()) > std::atof(speed.c_str()))
    s += "-" + gust;
  if (unit != nullptr && unit[0] != '\0')
    s += std::string(" ") + unit;
  return s;
}

/// Where the wind arrow points, degrees clockwise from up: downwind of `dir` (radians, from);
/// NAN when not finite.
inline double arrow_degrees(double dir) {
  if (!std::isfinite(dir))
    return NAN;
  const double d = std::fmod(std::fmod(dir * 180.0 / M_PI + 180.0, 360.0) + 360.0, 360.0);
  return std::round(d * 10.0) / 10.0;
}

struct Fit {
  int count;
  bool vertical;
  bool third;
  int icon;
};

/// The layout of a content box (forecastFit in forecast.ts).
inline Fit fit(int width, int height, int line, int header, int days, bool third) {
  using namespace sizes;
  const int avail = std::max(0, height - header);
  if (height > width) {
    const int count = std::max(1, std::min(days, avail / FORECAST_MIN_ROW));
    const int row = avail / count;
    int icon = std::min(row - 4, width / 4);
    if (icon < FORECAST_MIN_ICON)
      icon = 0;
    return {count, true, third && width >= FORECAST_ROW_THIRD_WIDTH, icon};
  }
  const int count = std::max(1, std::min(days, width / FORECAST_MIN_COLUMN));
  const int column = width / count;
  const int widest = column * FORECAST_ICON_PERCENT / 100;
  int icon = std::min(widest, avail - 3 * line);
  bool shown = third;
  if (!third || icon < FORECAST_MIN_ICON) {
    shown = false;
    icon = std::min(widest, avail - 2 * line);
  }
  if (icon < FORECAST_MIN_ICON)
    icon = 0;
  return {count, false, shown, icon};
}

/// The icon named in an answer ("rainy"); NONE for an unknown name.
inline int8_t icon_named(const char *name) {
  for (int i = 0; i < weather_shapes::ICON_COUNT; i++)
    if (std::strcmp(weather_shapes::NAMES[i], name) == 0)
      return static_cast<int8_t>(i);
  return weather_shapes::NONE;
}

}  // namespace forecast
}  // namespace esphelm

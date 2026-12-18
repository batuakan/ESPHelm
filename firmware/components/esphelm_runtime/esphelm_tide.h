// Tide tile maths, text and layout (ADR-0057), mirroring packages/schema/src/tide.ts, and the
// answer the display keeps; fixtures/tide.cases.json proves they agree (tide.cpp.test.ts).
// No LVGL or JSON in here (tide_parse.h reads the plugin's answer).
#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <string>

#include "esphelm_clock.h"
#include "esphelm_sizes.h"

namespace esphelm {
namespace tide {

/// A high or low water: UTC seconds, metres.
struct Extreme {
  int64_t time{0};
  float level{0};
  bool high{false};
};

/// The last answer: fixed arrays, no allocation when it is replaced (about 1.3 KB).
struct Data {
  int64_t updated{0};  // UTC seconds
  int64_t start{0};    // UTC seconds of levels[0]
  int32_t step{0};     // seconds between levels
  uint16_t count{0};
  float levels[sizes::TIDE_MAX_LEVELS]{};
  uint8_t extreme_count{0};
  Extreme extremes[sizes::TIDE_MAX_EXTREMES];
  char station[sizes::TIDE_STATION_MAX + 1]{};
  char datum[9]{};
};

/// The answer the display shows, and a count that changes with it (tiles redraw on a change).
struct Store {
  Data data;
  bool has{false};
  uint32_t version{0};
  void set(const Data &d) {
    this->data = d;
    this->has = true;
    this->version++;
  }
};

/// The levels as tide.ts's TideSeries: `start` in UTC seconds.
struct Series {
  int64_t start;
  int32_t step;
  const float *levels;
  int count;
};

inline Series series(const Data &d) { return {d.start, d.step, d.levels, d.count}; }

/// The height at `t`, linear between levels; false outside them (tideLevelAt).
inline bool level_at(const Series &s, double t, double &out) {
  if (s.count < 2 || s.step <= 0)
    return false;
  const double x = (t - static_cast<double>(s.start)) / s.step;
  if (x < 0 || x > s.count - 1)
    return false;
  const int i = std::min(s.count - 2, static_cast<int>(std::floor(x)));
  const double f = x - i;
  out = s.levels[i] + (static_cast<double>(s.levels[i + 1]) - s.levels[i]) * f;
  return true;
}

/// The first high and the first low after `t`; null for one there isn't (tideNext).
inline void next(const Extreme *e, int n, double t, const Extreme *&high, const Extreme *&low) {
  high = nullptr;
  low = nullptr;
  for (int i = 0; i < n; i++) {
    if (static_cast<double>(e[i].time) <= t)
      continue;
    if (e[i].high && (high == nullptr || e[i].time < high->time))
      high = &e[i];
    if (!e[i].high && (low == nullptr || e[i].time < low->time))
      low = &e[i];
  }
}

/// Whether the tide rises at `t`: 1, 0, or -1 when neither the extremes nor the levels say
/// (tideRising).
inline int rising(const Series &s, const Extreme *e, int n, double t) {
  const Extreme *high, *low;
  next(e, n, t, high, low);
  if (high != nullptr && (low == nullptr || high->time < low->time))
    return 1;
  if (low != nullptr)
    return 0;
  double a, b;
  if (!level_at(s, t, a) || !level_at(s, t + s.step, b) || a == b)
    return -1;
  return b > a ? 1 : 0;
}

/// The height range a curve from `from` to `to` is drawn in; false when the levels don't reach
/// into that time (tideRange).
inline bool range(const Series &s, const Extreme *e, int n, double from, double to, double &lo, double &hi) {
  lo = INFINITY;
  hi = -INFINITY;
  auto take = [&](double v) {
    lo = std::min(lo, v);
    hi = std::max(hi, v);
  };
  double v;
  if (level_at(s, from, v))
    take(v);
  if (level_at(s, to, v))
    take(v);
  for (int i = 0; i < s.count; i++) {
    const double t = static_cast<double>(s.start) + static_cast<double>(i) * s.step;
    if (t >= from && t <= to)
      take(s.levels[i]);
  }
  for (int i = 0; i < n; i++)
    if (static_cast<double>(e[i].time) >= from && static_cast<double>(e[i].time) <= to)
      take(e[i].level);
  if (lo > hi)
    return false;
  const double pad = std::max((hi - lo) * 0.1, 0.05);
  lo -= pad;
  hi += pad;
  return true;
}

struct Fit {
  int plot;  // the curve's height in px, 0 for text only
  int rows;  // text rows under the curve (or alone)
  bool one_row;
  bool long_text;
  bool labels;
};

/// The layout of a content box (tideFit in tide.ts).
inline Fit fit(int width, int height, int line, int header) {
  using namespace sizes;
  const int avail = std::max(0, height - header);
  const bool one_row = width >= TIDE_ONE_ROW_WIDTH;
  const int rows = one_row ? 1 : 2;
  const int plot = avail - rows * line;
  if (plot < TIDE_MIN_PLOT) {
    // Text only: one line holds both texts, so long ones need twice the width.
    const int text_rows = std::max(0, std::min(2, avail / std::max(1, line)));
    return {0, text_rows, false, (text_rows >= 2 ? width : width / 2) >= TIDE_LONG_TEXT_WIDTH, false};
  }
  return {plot, rows, one_row, (one_row ? width / 2 : width) >= TIDE_LONG_TEXT_WIDTH,
          plot >= TIDE_LABELS_PLOT && width >= TIDE_LABELS_WIDTH};
}

/// Metres to feet, as the units table converts (`ft`).
inline constexpr double FEET_PER_METRE = 3.280839895013123;

/// "1.4 m", "4.6 ft"; "--" when not finite (tideHeight).
inline std::string height(double m, bool feet) {
  if (!std::isfinite(m))
    return "--";
  char buf[24];
  std::snprintf(buf, sizeof(buf), "%.1f %s", feet ? m * FEET_PER_METRE : m, feet ? "ft" : "m");
  return buf;
}

/// "14:32", or "2:32 PM" in 12-hour time (tideTime).
inline std::string time(int64_t utc, int32_t offset, bool hour12) {
  char buf[12];
  const char *suffix;
  wallclock::time_text(utc + offset, hour12, false, buf, sizeof(buf), suffix);
  std::string out = buf;
  if (suffix[0] != '\0')
    out += std::string(" ") + suffix;
  return out;
}

/// "High 14:32 2.1 m" (long) or "H 14:32" (tideExtremeText).
inline std::string extreme_text(bool high, const std::string &time, const std::string &height, bool long_text) {
  if (!long_text)
    return std::string(high ? "H " : "L ") + time;
  return std::string(high ? "High " : "Low ") + time + " " + height;
}

/// A point of the curve in the plot's pixels (0,0 top left).
struct PlotPoint {
  float x, y;
};

/// The curve of a plot `w` x `h` px: the window's levels with its ends and now between them, now's
/// point, and the highs and lows in the window. About 2.4 KB: the tile sets keep one, shared by
/// every tide tile (drawing happens on LVGL's loop, one tile at a time).
struct Plot {
  int count{0};
  PlotPoint points[sizes::TIDE_MAX_LEVELS + 3];
  int now_index{-1};  // the point at now; -1 when the levels don't reach now
  int mark_count{0};
  PlotPoint marks[sizes::TIDE_MAX_EXTREMES];  // where each high and low is on the curve
  const Extreme *mark_of[sizes::TIDE_MAX_EXTREMES]{};
};

/// The curve from TIDE_BACK_HOURS before `now` to TIDE_AHEAD_HOURS after it, in a plot `w` x `h`
/// px with `pad` px kept free above and below (for the times of the highs and lows); false when
/// the levels don't reach into that time.
inline bool plot(const Data &d, int64_t now, int w, int h, int pad, Plot &out) {
  out.count = 0;
  out.now_index = -1;
  out.mark_count = 0;
  const Series s = series(d);
  const double from = static_cast<double>(now) - sizes::TIDE_BACK_HOURS * 3600.0;
  const double to = static_cast<double>(now) + sizes::TIDE_AHEAD_HOURS * 3600.0;
  double lo, hi;
  if (w < 2 || h < 2 || !range(s, d.extremes, d.extreme_count, from, to, lo, hi))
    return false;
  const double top = pad, bottom = std::max<double>(top + 1, h - 1 - pad);
  auto x_of = [&](double t) { return static_cast<float>((t - from) / (to - from) * (w - 1)); };
  auto y_of = [&](double v) { return static_cast<float>(top + (hi - v) / (hi - lo) * (bottom - top)); };
  auto add = [&](double t, double v) {
    if (out.count < static_cast<int>(sizeof(out.points) / sizeof(out.points[0])))
      out.points[out.count++] = {x_of(t), y_of(v)};
  };
  double v;
  if (level_at(s, from, v))
    add(from, v);
  bool now_added = false;
  for (int i = 0; i < s.count; i++) {
    const double t = static_cast<double>(s.start) + static_cast<double>(i) * s.step;
    if (t <= from || t >= to)
      continue;
    if (!now_added && t >= static_cast<double>(now) && level_at(s, now, v)) {
      out.now_index = out.count;
      add(static_cast<double>(now), v);
      now_added = true;
      if (t == static_cast<double>(now))
        continue;
    }
    add(t, s.levels[i]);
  }
  if (!now_added && level_at(s, now, v)) {
    out.now_index = out.count;
    add(static_cast<double>(now), v);
  }
  if (level_at(s, to, v))
    add(to, v);
  for (int i = 0; i < d.extreme_count && out.mark_count < sizes::TIDE_MAX_EXTREMES; i++) {
    const Extreme &e = d.extremes[i];
    if (static_cast<double>(e.time) < from || static_cast<double>(e.time) > to)
      continue;
    out.marks[out.mark_count] = {x_of(static_cast<double>(e.time)), y_of(e.level)};
    out.mark_of[out.mark_count++] = &e;
  }
  return out.count >= 2;
}

}  // namespace tide
}  // namespace esphelm

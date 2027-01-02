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
/// `no_station`: signalk-tides has no station near the vessel any more, so the last answer is for
/// somewhere else; tiles draw it stale and say so until an answer comes again.
struct Store {
  Data data;
  bool has{false};
  bool no_station{false};
  uint32_t version{0};
  void set(const Data &d) {
    this->data = d;
    this->has = true;
    this->no_station = false;
    this->version++;
  }
  void set_no_station() {
    if (this->no_station)
      return;
    this->no_station = true;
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

/// The height range a curve from `from` to `to` is drawn in, with the keel's level when it is
/// finite (ADR-0058); false when the levels don't reach into that time (tideRange).
inline bool range(const Series &s, const Extreme *e, int n, double from, double to, double &lo, double &hi,
                  double keel = NAN) {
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
  if (std::isfinite(keel))
    take(keel);
  const double pad = std::max((hi - lo) * 0.1, 0.05);
  lo -= pad;
  hi += pad;
  return true;
}

/// The keel against the tide (ADR-0058, tideKeel): its height above the datum, the least water
/// under it from now to `to` (below 0 it touches bottom), and when the water first drops below it
/// (has_dry false: not by then).
struct Keel {
  double level{NAN};
  double least{NAN};
  bool has_dry{false};
  int64_t dry{0};
};

/// The keel's level with `under_keel` m of water under it now and what the tide does to it until
/// `to`, the boat staying where it is: the levels and the extremes after now in time order, with
/// the heights at now and `to`. False when the levels don't reach now or the depth isn't finite.
inline bool keel(const Series &s, const Extreme *e, int n, double now, double to, double under_keel, Keel &out) {
  double at_now;
  if (!level_at(s, now, at_now) || !std::isfinite(under_keel))
    return false;
  const double level = at_now - under_keel;
  double least = under_keel;
  bool has_dry = under_keel < 0;
  double dry = now;
  double pt = now, pv = at_now;
  auto visit = [&](double t, double v) {
    least = std::min(least, v - level);
    if (!has_dry && pv >= level && v < level) {
      has_dry = true;
      dry = v == pv ? t : pt + (pv - level) / (pv - v) * (t - pt);
    }
    pt = t;
    pv = v;
  };
  int j = 0;
  for (int i = 0; i < s.count; i++) {
    const double t = static_cast<double>(s.start) + static_cast<double>(i) * s.step;
    if (t <= now)
      continue;
    if (t > to)
      break;
    for (; j < n && static_cast<double>(e[j].time) < t; j++)
      if (static_cast<double>(e[j].time) > now)
        visit(static_cast<double>(e[j].time), e[j].level);
    visit(t, s.levels[i]);
  }
  for (; j < n && static_cast<double>(e[j].time) < to; j++)
    if (static_cast<double>(e[j].time) > now)
      visit(static_cast<double>(e[j].time), e[j].level);
  double end;
  if (level_at(s, to, end) && to > pt)
    visit(to, end);
  out.level = level;
  out.least = least;
  out.has_dry = has_dry;
  out.dry = has_dry ? static_cast<int64_t>(std::llround(dry)) : 0;
  return true;
}

/// Whether the keel is shown (tideKeelShown): the least water under it is under `shallow` m and
/// the boat isn't faster than TIDE_KEEL_MAX_SPEED m/s (`speed` NAN: not known, not checked).
inline bool keel_shown(const Keel &k, double shallow, double speed) {
  return std::isfinite(k.least) && k.least < shallow &&
         (!std::isfinite(speed) || speed <= sizes::TIDE_KEEL_MAX_SPEED);
}

/// The depth and speed a tide tile follows for its keel (ADR-0058). The depth is the mean of the
/// values since the last redraw (a minute), so one noisy reading doesn't move the line; either is
/// NAN once older than the tile's stale time.
struct KeelInput {
  double sum{0};
  int n{0};
  double depth{NAN};
  uint32_t depth_ms{0};
  double speed{NAN};
  uint32_t speed_ms{0};
  bool moving{false};
  // Redraw now, not at the next minute: the first depth since none was known, or the boat starting
  // or stopping (the speed crossing TIDE_KEEL_MAX_SPEED).
  bool fresh{false};
  void on_depth(double v, uint32_t now) {
    if (!std::isfinite(v))
      return;
    if (!std::isfinite(this->depth) && this->n == 0)
      this->fresh = true;
    this->sum += v;
    this->n++;
    this->depth_ms = now;
  }
  void on_speed(double v, uint32_t now) {
    const bool moving = std::isfinite(v) && v > sizes::TIDE_KEEL_MAX_SPEED;
    if (moving != this->moving)
      this->fresh = true;
    this->moving = moving;
    this->speed = v;
    this->speed_ms = now;
  }
  /// At a redraw: the depth and the speed to draw with.
  void take(uint32_t now, uint32_t stale_ms, double &depth_out, double &speed_out) {
    if (this->n > 0) {
      this->depth = this->sum / this->n;
      this->sum = 0;
      this->n = 0;
    }
    this->fresh = false;
    if (this->depth_ms == 0 || now - this->depth_ms > stale_ms)
      this->depth = NAN;
    depth_out = this->depth;
    speed_out = this->speed_ms != 0 && now - this->speed_ms <= stale_ms ? this->speed : NAN;
  }
};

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
/// The caption when signalk-tides has no station near the vessel; the tile is drawn stale.
inline constexpr const char *NO_STATION = "No station near";

/// The tile's caption: the station the tide is for in place of the label, NO_STATION when
/// signalk-tides has none near the vessel, else the label (tideCaption).
inline std::string caption(const std::string &label, const char *station, bool no_station) {
  if (no_station)
    return NO_STATION;
  return station != nullptr && station[0] != '\0' ? std::string(station) : label;
}

inline std::string extreme_text(bool high, const std::string &time, const std::string &height, bool long_text) {
  if (!long_text)
    return std::string(high ? "H " : "L ") + time;
  return std::string(high ? "High " : "Low ") + time + " " + height;
}

/// "Aground 14:20" ("Aground now") when the keel will touch bottom, else "Least 0.4 m"
/// (tideKeelText).
inline std::string keel_text(const Keel &k, int64_t now, int32_t offset, bool hour12, bool feet) {
  if (k.has_dry)
    return k.dry <= now ? std::string("Aground now") : "Aground " + time(k.dry, offset, hour12);
  return "Least " + height(k.least, feet);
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
  float keel_y{-1};  // the keel's level (ADR-0058); -1 without one
};

/// The curve from TIDE_BACK_HOURS before `now` to TIDE_AHEAD_HOURS after it, in a plot `w` x `h`
/// px with `pad` px kept free above and below (for the times of the highs and lows), with the
/// keel's level in its range when `keel` is finite; false when the levels don't reach into that
/// time.
inline bool plot(const Data &d, int64_t now, int w, int h, int pad, Plot &out, double keel = NAN) {
  out.count = 0;
  out.now_index = -1;
  out.mark_count = 0;
  out.keel_y = -1;
  const Series s = series(d);
  const double from = static_cast<double>(now) - sizes::TIDE_BACK_HOURS * 3600.0;
  const double to = static_cast<double>(now) + sizes::TIDE_AHEAD_HOURS * 3600.0;
  double lo, hi;
  if (w < 2 || h < 2 || !range(s, d.extremes, d.extreme_count, from, to, lo, hi, keel))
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
  if (std::isfinite(keel))
    out.keel_y = y_of(keel);
  return out.count >= 2;
}

}  // namespace tide
}  // namespace esphelm

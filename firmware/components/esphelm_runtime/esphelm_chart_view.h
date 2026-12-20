#pragma once
// The chart tile's pinch to zoom (ADR-0059): how far a pinch may scale the map, the zoom level it
// ends at, and the middle of the view that keeps the map point under the fingers under them. And
// heading up / course up (ADR-0060): turning offsets between the map and the screen, when the map
// turns, and when course up holds still. Pure maths, tested with g++
// (firmware/test/chart_view.cpp.test.ts).

#include <algorithm>
#include <cmath>
#include <cstdint>

namespace esphelm {
namespace chart_view {

constexpr int MIN_ZOOM = 1;
constexpr int MAX_ZOOM = 20;

/// A pinch's scale (finger distance over the distance at the start), kept so that the zoom it
/// ends at stays within MIN_ZOOM..MAX_ZOOM; 1 for anything that isn't a positive number.
inline double clamp_scale(int zoom, double scale) {
  if (!std::isfinite(scale) || scale <= 0)
    return 1.0;
  const double lo = std::ldexp(1.0, MIN_ZOOM - zoom), hi = std::ldexp(1.0, MAX_ZOOM - zoom);
  return std::fmax(lo, std::fmin(hi, scale));
}

/// The zoom level a pinch of `scale` ends at: the nearest whole level, within the limits.
inline int zoom_after(int zoom, double scale) {
  const int z = zoom + static_cast<int>(std::lround(std::log2(clamp_scale(zoom, scale))));
  return std::max(MIN_ZOOM, std::min(MAX_ZOOM, z));
}

/// The middle of the view during a pinch, in fractional tile coordinates at the chart's zoom, so
/// that the map point under the fingers' first midpoint stays under their midpoint now.
/// c0: the middle of the view when the pinch started; m0, m: the midpoints then and now, in
/// pixels from the middle of the view; `tile`: a map tile's size in pixels at scale 1.
inline void focus_centre(double c0x, double c0y, double m0x, double m0y, double mx, double my, double scale,
                         double tile, double &cx, double &cy) {
  const double px = c0x + m0x / tile, py = c0y + m0y / tile;
  cx = px - mx / (tile * scale);
  cy = py - my / (tile * scale);
}

/// The map turns once the direction up moved this far (degrees) ...
constexpr double TURN_STEP_DEG = 2.0;
/// ... and at most this often (ms), so a compass that wanders by a degree doesn't redraw the map.
constexpr uint32_t TURN_MS = 250;
/// Course up holds its angle below this speed over ground (m/s, 1 kn): COG wanders when stopped.
constexpr double HOLD_SOG = 0.5144;

/// The smallest difference b - a between two angles in radians, in [-pi, pi).
inline double angle_diff(double a, double b) {
  double d = std::fmod(b - a + M_PI, 2 * M_PI);
  if (d < 0)
    d += 2 * M_PI;
  return d - M_PI;
}

/// A map offset (pixels east, pixels south) as a screen offset on a map turned so that the
/// direction `up` (radians, clockwise from north) points up.
inline void to_screen(double x, double y, double up, double &sx, double &sy) {
  const double c = std::cos(up), s = std::sin(up);
  sx = x * c + y * s;
  sy = -x * s + y * c;
}

/// A screen offset as a map offset (the inverse of to_screen).
inline void to_map(double sx, double sy, double up, double &x, double &y) {
  const double c = std::cos(up), s = std::sin(up);
  x = sx * c - sy * s;
  y = sx * s + sy * c;
}

/// Whether a map shown turned to `shown` turns to `target` now: it moved TURN_STEP_DEG or more
/// and the last turn was TURN_MS or more ago.
inline bool turn_due(double shown, double target, uint32_t last_ms, uint32_t now) {
  return std::fabs(angle_diff(shown, target)) >= TURN_STEP_DEG * M_PI / 180.0 && now - last_ms >= TURN_MS;
}

/// Whether course up holds its angle: the speed over ground is known and below HOLD_SOG.
inline bool course_hold(bool has_sog, double sog) { return has_sog && std::isfinite(sog) && sog < HOLD_SOG; }

}  // namespace chart_view
}  // namespace esphelm

#pragma once
// The chart tile's pinch to zoom (ADR-0059): how far a pinch may scale the map, the zoom level it
// ends at, and the middle of the view that keeps the map point under the fingers under them.
// Pure maths, tested with g++ (firmware/test/chart_view.cpp.test.ts).

#include <algorithm>
#include <cmath>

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

}  // namespace chart_view
}  // namespace esphelm

#pragma once
// Hvac tile arithmetic and text (ADR-0053). Mirrors packages/schema/src/hvac.ts;
// packages/schema/fixtures/hvac.cases.json proves they agree. No ESPHome or LVGL dependencies.

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>

namespace esphelm {
namespace hvac {

/// The − / + row a tile shows (HVAC_ADJUSTS order).
enum class Adjusts : uint8_t { TARGET, LEVEL, NONE };
inline constexpr const char *ADJUSTS_NAMES[] = {"target", "level", "none"};

/// Decimals a setpoint shows: `decimals` if >= 0, else as many as `step` needs (1, 0.5, 0.25: 0, 1, 2).
inline int decimals(double step, int decimals) {
  if (decimals >= 0)
    return decimals;
  for (int d = 0; d < 3; d++) {
    const double scaled = step * std::pow(10.0, d);
    if (std::fabs(scaled - std::floor(scaled + 0.5)) < 1e-9)
      return d;
  }
  return 3;
}

/// `value` moved `delta` steps, on the step grid from `min`, within min..max, rounded to `dec` decimals.
inline double step(double value, int delta, double min, double max, double step, int dec) {
  const auto clamp = [&](double v) { return std::min(max, std::max(min, v)); };
  const double moved = clamp(value + delta * step);
  const double snapped = clamp(min + std::floor((moved - min) / step + 0.5) * step);
  const double f = std::pow(10.0, dec);
  return std::floor(snapped * f + 0.5) / f;
}

/// The row to show: the current mode's (`has_picked`: the mode value is one of the tile's), else the
/// target if the tile has one, else the level, else none; a row whose setpoint is missing is none.
inline Adjusts adjusts(bool has_target, bool has_level, bool has_picked, Adjusts picked) {
  const Adjusts want = has_picked ? picked : has_target ? Adjusts::TARGET : has_level ? Adjusts::LEVEL : Adjusts::NONE;
  if (want == Adjusts::TARGET && !has_target)
    return Adjusts::NONE;
  if (want == Adjusts::LEVEL && !has_level)
    return Adjusts::NONE;
  return want;
}

/// A setpoint's text into `out`: "22 °C", "21.5 °C", "5"; `unit_label` null or "" for none.
/// Rounded half up first (printf alone rounds 22.5 to "22").
inline void setpoint_text(double value, const char *unit_label, int dec, char *out, size_t n) {
  const double f = std::pow(10.0, dec);
  double rounded = std::floor(value * f + 0.5) / f;
  if (rounded == 0)
    rounded = 0;  // no "-0"
  if (unit_label != nullptr && unit_label[0] != '\0')
    std::snprintf(out, n, "%.*f %s", dec, rounded, unit_label);
  else
    std::snprintf(out, n, "%.*f", dec, rounded);
}

/// A mode's button text into `out`: `label` if not empty, else `value` with a capital first letter.
inline void mode_title(const char *value, const char *label, char *out, size_t n) {
  if (n == 0)
    return;
  std::snprintf(out, n, "%s", label != nullptr && label[0] != '\0' ? label : value);
  if ((label == nullptr || label[0] == '\0') && out[0] >= 'a' && out[0] <= 'z')
    out[0] = static_cast<char>(out[0] - 'a' + 'A');
}

}  // namespace hvac
}  // namespace esphelm

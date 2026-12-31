#pragma once
// Tank tile colours, text and rows (ADR-0067). Mirrors packages/schema/src/tank.ts;
// packages/schema/fixtures/tank.cases.json proves they agree. No ESPHome or LVGL dependencies.

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>

#include "esphelm_sizes.h"
#include "esphelm_units.h"

namespace esphelm {
namespace tank {

/// SignalK's tank types, in the schema's TANK_FLUIDS order; UNKNOWN for none.
enum class Fluid : int8_t {
  UNKNOWN = -1,
  FRESH_WATER,
  WASTE_WATER,
  BLACK_WATER,
  FUEL,
  LUBRICATION,
  LIVE_WELL,
  BAIT_WELL,
  GAS,
  BALLAST
};
inline constexpr int FLUIDS = 9;
inline constexpr const char *FLUID_NAMES[FLUIDS] = {"freshWater", "wasteWater", "blackWater",
                                                    "fuel",       "lubrication", "liveWell",
                                                    "baitWell",   "gas",        "ballast"};

/// The fill colour of each fluid at a normal level (0xRRGGBB), then an unknown fluid's (TANK_COLORS).
inline constexpr uint32_t COLORS[FLUIDS + 1] = {0x2fb8b0, 0x9a7650, 0x6b4c3a, 0xf08a24, 0xb3a03a,
                                                0x3a8ee0, 0x4aa8d8, 0x9c6ad6, 0x6f86a0, 0x8a96a3};

/// A fluid's name to its value; UNKNOWN when it is none of SignalK's.
inline Fluid fluid_named(const char *name, size_t len) {
  for (int i = 0; i < FLUIDS; i++) {
    if (std::strlen(FLUID_NAMES[i]) == len && std::strncmp(FLUID_NAMES[i], name, len) == 0)
      return static_cast<Fluid>(i);
  }
  return Fluid::UNKNOWN;
}

/// The tank's fluid: `fluid` when set, else the path's tanks.<fluid>.… segment (tankFluid()).
inline Fluid fluid_of(const char *path, Fluid fluid) {
  if (fluid != Fluid::UNKNOWN)
    return fluid;
  if (std::strncmp(path, "tanks.", 6) != 0)
    return Fluid::UNKNOWN;
  const char *name = path + 6;
  const char *end = std::strchr(name, '.');
  if (end == nullptr)
    return Fluid::UNKNOWN;
  for (const char *c = name; c < end; c++) {
    if (!((*c >= 'a' && *c <= 'z') || (*c >= 'A' && *c <= 'Z')))
      return Fluid::UNKNOWN;
  }
  return fluid_named(name, static_cast<size_t>(end - name));
}

/// A fluid's fill colour (tankColor()).
inline uint32_t color(Fluid fluid) {
  const int i = static_cast<int>(fluid);
  return COLORS[i < 0 || i >= FLUIDS ? FLUIDS : i];
}

/// Black (true) or white (false) text on a fill of `rgb` (textOnFill()).
inline bool black_on(uint32_t rgb) {
  const uint32_t r = (rgb >> 16) & 0xff, g = (rgb >> 8) & 0xff, b = rgb & 0xff;
  return 299 * r + 587 * g + 114 * b >= 170000;
}

/// How full the column is drawn, 0..1 (tankFraction()); false when unknown.
inline bool fraction(bool has, double level, double &out) {
  if (!has || !std::isfinite(level))
    return false;
  out = level < 0 ? 0 : (level > 1 ? 1 : level);
  return true;
}

/// The volume in m3 (tankVolume()): `volume` when known and not negative, else the level (0..1)
/// times a positive capacity; false when neither.
inline bool volume(bool has_level, double level, bool has_volume, double vol, bool has_capacity, double capacity,
                   double &out) {
  if (has_volume && std::isfinite(vol) && vol >= 0) {
    out = vol;
    return true;
  }
  double f;
  if (!fraction(has_level, level, f) || !has_capacity || !std::isfinite(capacity) || !(capacity > 0))
    return false;
  out = f * capacity;
  return true;
}

/// A volume in m3 as "102 L" into `out` (volumeText()); `decimals` < 0 means 0.
inline void volume_text(double m3, const units::UnitDef &unit, int decimals, char *out, size_t n) {
  const int d = decimals < 0 ? 0 : decimals;
  double v = units::to_display(m3, unit);
  if (std::fabs(v) < 0.5 * std::pow(10.0, -d))
    v = 0;
  std::snprintf(out, n, "%.*f %s", d, v, unit.label);
}

/// Which rows a tank tile shows and where its column goes (tankRows() in tank.ts), in device pixels.
struct Rows {
  int line{0};
  bool label{false}, volume{false};
  int top{0}, height{0}, width{0}, left{0};
};

/// Rows for a `width` x `height` content box, with the full fonts' line heights `ladder` (`count`
/// of them, any order) and the rows the tile has.
inline Rows rows(int width, int height, const int *ladder, int count, bool label, bool volume) {
  Rows r;
  int smallest = 0;
  for (int i = 0; i < count; i++) {
    if (smallest == 0 || ladder[i] < smallest)
      smallest = ladder[i];
  }
  r.line = smallest;
  for (int i = 0; i < count; i++) {
    const int l = ladder[i];
    if (l > r.line && l * 100 <= height * sizes::TANK_LINE_PERCENT && l * sizes::TANK_LINE_WIDTHS <= width)
      r.line = l;
  }
  r.label = label;
  r.volume = volume;
  auto kept = [&]() { return (int) r.label + (int) r.volume; };
  bool *order[2] = {&r.volume, &r.label};
  for (bool *row : order) {
    if (height - kept() * r.line >= sizes::TANK_MIN_BODY)
      break;
    *row = false;
  }
  r.top = r.label ? r.line : 0;
  r.height = height - kept() * r.line;
  if (r.height < 0)
    r.height = 0;
  r.width = r.height * sizes::TANK_COLUMN_ASPECT / 100;
  if (r.width > width)
    r.width = width;
  if (r.width < 0)
    r.width = 0;
  r.left = (width - r.width) / 2;
  return r;
}

}  // namespace tank
}  // namespace esphelm

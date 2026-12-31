#pragma once
// The values of a tank tile (ADR-0067), for both tile sets: what each renderer shows, from the
// tile's bindings. It draws nothing. Main loop only.

#include <cmath>
#include <string>
#include <vector>

#include "esphelm_tank.h"
#include "widget_base.h"

namespace esphome {
namespace esphelm_runtime {

/// The rows of a tank tile in `fonts` (full fonts only) for a w x h content box; `font` is set to
/// the rows' font.
inline esphelm::tank::Rows tank_rows(const Fonts &fonts, int32_t w, int32_t h, bool label, bool volume,
                                     const lv_font_t *&font) {
  int lines[Fonts::MAX_LADDER];
  const lv_font_t *by_line[Fonts::MAX_LADDER];
  int n = 0;
  for (uint8_t i = 0; i < fonts.count; i++) {
    if (!fonts.digits[i]) {
      lines[n] = line_height(fonts.ladder[i]);
      by_line[n++] = fonts.ladder[i];
    }
  }
  const auto rows = esphelm::tank::rows(w, h, lines, n, label, volume);
  font = fonts.small;
  for (int i = 0; i < n; i++) {
    if (lines[i] == rows.line)
      font = by_line[i];
  }
  return rows;
}

class TankValues {
 public:
  void init(const esphelm::Tile &tile, const WidgetEnv &env, uint32_t now) {
    zones_ = tile.zones;
    level_.b.item = tile.data;
    level_.b.stale_ms = stale_ms(tile.data, env);
    level_.b.last_value_ms = now;
    suffix = tile.data.unit != nullptr ? tile.data.unit->label : "";
    esphelm::tank::Fluid f = esphelm::tank::Fluid::UNKNOWN;
    if (tile.tank) {
      cfg_ = *tile.tank;
      f = static_cast<esphelm::tank::Fluid>(cfg_.fluid);
      if (cfg_.has_volume) {
        volume_.b.item = cfg_.volume;
        volume_.b.stale_ms = stale_ms(cfg_.volume, env);
        volume_.b.last_value_ms = now;
      }
      capacity_.b.item.path = cfg_.capacity_path;
    }
    fluid = esphelm::tank::fluid_of(tile.data.path.c_str(), f);
    // The volume's unit and decimals; litres without one.
    unit_ = cfg_.has_volume && cfg_.volume.unit != nullptr ? cfg_.volume.unit : esphelm::units::find_unit("L");
    decimals_ = cfg_.has_volume ? cfg_.volume.decimals : 0;
    compute_();
  }

  void paths(std::vector<std::string> &out) const {
    out.push_back(level_.b.item.path);
    if (cfg_.has_volume)
      out.push_back(cfg_.volume.path);
    if (!cfg_.capacity_path.empty())
      out.push_back(cfg_.capacity_path);
  }

  void on_value(const std::string &path, ArduinoJson::JsonVariantConst v, uint32_t now) {
    if (path == level_.b.item.path)
      level_.set(v, now);
    if (cfg_.has_volume && path == cfg_.volume.path)
      volume_.set(v, now);
    if (!cfg_.capacity_path.empty() && path == cfg_.capacity_path) {
      // A capacity hardly changes and is often sent once: known from its first value, never stale.
      const bool had = capacity_.has_si;
      const double was = capacity_.si;
      capacity_.set(v, now);
      capacity_dirty_ = capacity_dirty_ || capacity_.has_si != had || capacity_.si != was;
    }
  }

  /// True when the texts changed (throttled to DRAW_INTERVAL_MS) or a value went stale.
  bool due(uint32_t now) {
    bool any = false, stale;
    any |= level_.b.due(now, stale);
    if (cfg_.has_volume)
      any |= volume_.b.due(now, stale);
    if (capacity_dirty_) {
      capacity_dirty_ = false;
      any = true;
    }
    if (any)
      compute_();
    return any;
  }

  /// Whether the tile can show a volume at all (whether or not it is known now).
  bool volume_row() const { return cfg_.has_volume || !cfg_.capacity_path.empty(); }
  const std::string &label() const { return level_.b.item.label; }

  esphelm::tank::Fluid fluid{esphelm::tank::Fluid::UNKNOWN};
  std::string suffix;  // the level's unit, "%"
  // What to show, after due() (or init()):
  bool live{false};     // the level is fresh
  double fraction{0};   // 0..1, of the SignalK ratio
  std::string number;   // "65", "--"
  std::string volume;   // "102 L", "" when unknown
  /// The level's zone, when it is live and in one.
  bool zone(esphelm::ZoneState &out) const {
    return live && level_.b.has_number && esphelm::value_zone_state(level_.b.number, zones_, out);
  }

 private:
  struct Item {
    Binding b;
    bool has_si{false};
    double si{0};
    void set(ArduinoJson::JsonVariantConst v, uint32_t now) {
      b.set(v, now);
      has_si = !v.is<bool>() && v.is<double>() && std::isfinite(v.as<double>());
      si = has_si ? v.as<double>() : 0;
    }
    bool fresh() const { return !b.stale_shown && has_si; }
  };

  void compute_() {
    live = level_.fresh();
    double f = 0;
    fraction = esphelm::tank::fraction(live, level_.si, f) ? f : 0;
    number = live ? level_.b.text : "--";
    double m3;
    if (unit_ != nullptr && esphelm::tank::volume(live, level_.si, volume_.fresh(), volume_.si, capacity_.has_si,
                                                  capacity_.si, m3)) {
      char buf[24];
      esphelm::tank::volume_text(m3, *unit_, decimals_, buf, sizeof(buf));
      volume = buf;
    } else {
      volume = volume_row() ? "--" : "";
    }
  }

  esphelm::TankConfig cfg_;
  std::vector<esphelm::Zone> zones_;
  Item level_, volume_, capacity_;
  const esphelm::units::UnitDef *unit_{nullptr};
  int decimals_{0};
  bool capacity_dirty_{false};
};

}  // namespace esphelm_runtime
}  // namespace esphome

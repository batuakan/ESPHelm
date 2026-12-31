#pragma once
// The zones each tile of a layout draws with (ADR-0020): the server's for its path when there
// are any, else the layout's own. Pure C++, shared by the runtime and the editor's preview module
// (ADR-0048), so both pick zones the same way.

#include <algorithm>
#include <cstddef>
#include <functional>
#include <map>
#include <string>
#include <vector>

#include "esphelm_server_zones.h"
#include "layout_model.h"

namespace esphelm {

/// Tiles that draw zones: value, gauge, bar, graph, engine (its RPM, ADR-0032; its slots keep their
/// own), battery (its state of charge, ADR-0046) and tank (its level, ADR-0067).
inline bool has_zones(const Tile &tile) {
  return tile.type == TileType::VALUE || tile.type == TileType::GAUGE || tile.type == TileType::BAR ||
         tile.type == TileType::GRAPH || tile.type == TileType::ENGINE || tile.type == TileType::BATTERY ||
         tile.type == TileType::TANK;
}

/// Set every zoned tile's zones from `server` (by path, SI) or its `own_zones`. `changed(tile,
/// page, from_server)` is called for each tile whose zones changed. True if a tile on
/// `visible_page` changed.
inline bool apply_server_zones(Layout &layout, const std::map<std::string, std::vector<ServerZone>> &server,
                               size_t visible_page,
                               const std::function<void(const Tile &, size_t, bool)> &changed = nullptr) {
  bool visible_changed = false;
  for (size_t p = 0; p < layout.pages.size(); p++) {
    for (auto &t : layout.pages[p].tiles) {
      if (!has_zones(t))
        continue;
      std::vector<Zone> zones;
      auto it = server.find(t.data.path);
      if (it != server.end()) {
        // A graph takes them as a value tile does: open ends; its bands are cut to the axis it draws.
        const bool scale = t.type == TileType::GAUGE || t.type == TileType::BAR || t.type == TileType::ENGINE;
        server_zones_to_display(it->second, t.data.unit, scale ? &t.min : nullptr, scale ? &t.max : nullptr, zones);
      }
      const bool from_server = !zones.empty();
      if (!from_server)
        zones = t.own_zones;
      const bool same = zones.size() == t.zones.size() &&
                        std::equal(zones.begin(), zones.end(), t.zones.begin(), [](const Zone &a, const Zone &b) {
                          return a.from == b.from && a.to == b.to && a.state == b.state;
                        });
      if (same)
        continue;
      t.zones = std::move(zones);
      if (changed)
        changed(t, p, from_server);
      if (p == visible_page)
        visible_changed = true;
    }
  }
  return visible_changed;
}

}  // namespace esphelm

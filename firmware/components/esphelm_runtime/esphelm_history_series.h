#pragma once
// The values a layout records (ADR-0018, ADR-0019, ADR-0021) and the history popup's buttons for
// them. Shared by the runtime and the editor's preview module (ADR-0048), so the preview marks
// the same tiles as recording.

#include <string>
#include <vector>

#include "history_popup.h"
#include "layout_model.h"

namespace esphome {
namespace esphelm_runtime {

// Button text of a wind rose value without a label (ROSE_HISTORY_TITLES in packages/schema).
inline const char *const ROSE_HISTORY_TITLES[esphelm::RoseConfig::HISTORY_KEYS] = {
    "Centre 1", "Centre 2", "Centre 3", "Top left", "Top right", "Bottom left", "Bottom right", "AWA", "TWD", "HDG"};

/// The values of `tile` that ask to record, in the order of historySeries() in packages/schema:
/// a value, battery or tank tile with history on, a graph tile (it always records, ADR-0021), or a wind rose's
/// `history` names whose slot is filled.
inline void tile_series(const esphelm::Tile &tile, std::vector<HistorySeries> &out) {
  if (tile.type == esphelm::TileType::VALUE || tile.type == esphelm::TileType::GRAPH ||
      tile.type == esphelm::TileType::BATTERY || tile.type == esphelm::TileType::TANK) {
    if (tile.history || tile.type == esphelm::TileType::GRAPH)
      out.push_back({tile.id, "", tile.data.label, tile.data, tile.zones, tile.color});
    return;
  }
  if (tile.type != esphelm::TileType::WIND_ROSE || !tile.rose)
    return;
  const esphelm::RoseConfig &rose = *tile.rose;
  for (int i = 0; i < esphelm::RoseConfig::HISTORY_KEYS; i++) {
    if (!rose.history[i])
      continue;
    HistorySeries s;
    s.key = tile.id + "/" + esphelm::ROSE_HISTORY_NAMES[i];
    s.name = esphelm::ROSE_HISTORY_NAMES[i];
    if (i < esphelm::RoseConfig::MAX_SLOTS) {
      if (!rose.has_slot[i])
        continue;
      s.data = rose.slots[i];
      s.title = s.data.label.empty() ? ROSE_HISTORY_TITLES[i] : s.data.label;
    } else {
      // The angles the rose draws, in degrees like its markers.
      s.data.path = i == esphelm::RoseConfig::HISTORY_APPARENT ? rose.apparent_angle
                    : i == esphelm::RoseConfig::HISTORY_TRUE   ? rose.true_direction
                                                                 : rose.heading;
      s.data.unit = esphelm::units::find_unit("deg");
      s.data.decimals = 0;
      s.title = ROSE_HISTORY_TITLES[i];
    }
    if (s.data.label.empty())
      s.data.label = s.title;
    out.push_back(std::move(s));
  }
}

}  // namespace esphelm_runtime
}  // namespace esphome

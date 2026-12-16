#pragma once
// Page list (ADR-0056): every page of the layout, one row each, opened by a tap on the footer's
// title, so a layout with many pages needn't be stepped through with "<" and ">". A tap on a row
// shows that page. Over the page and below the alarm banner, on LVGL's top layer, like the
// settings panel; closed by its close button or a choice. Not a widget: it belongs to the runtime.
// Main loop only; its LVGL events only record what was pressed, the runtime applies it in loop().
// Memory: 4 LVGL objects plus 2 per page while open (a row and its text), none when closed.

#include <cstdint>
#include <string>
#include <vector>

#include "lvgl.h"
#include "layout_model.h"
#include "widgets.h"

namespace esphome {
namespace esphelm_runtime {

class PageList {
 public:
  void set_fonts(const Fonts &fonts) { this->fonts_ = fonts; }

  /// List the pages of `layout` with `current` marked. `top`: pixels left free for the alarm banner.
  void open(const esphelm::Layout &layout, size_t current, esphelm::Theme theme, int32_t top);
  void close();
  bool is_open() const { return this->root_ != nullptr; }

  /// Test hook and the buttons: "close", or "page=<n>" (0-based). Applied in tick().
  void tap(const std::string &part);
  /// Follow the theme and the banner (rebuilt for either). True if the list was built anew (the
  /// banner must go in front).
  bool tick(esphelm::Theme theme, int32_t top);

  /// A page was chosen (0-based; the list has closed); reported once.
  bool take_page(int &index);

 protected:
  void build_();

  Fonts fonts_;
  lv_obj_t *root_{nullptr};
  std::vector<std::string> titles_;  // "<n>  <title or id>", one per page
  size_t current_{0};
  esphelm::Theme theme_{esphelm::Theme::DAY};
  int32_t top_{0};
  bool pending_close_{false};
  int pending_page_{-1};  // tapped, applied in tick()
  int chosen_{-1};        // applied, for take_page()
};

}  // namespace esphelm_runtime
}  // namespace esphome

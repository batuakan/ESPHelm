#pragma once
// Builds LVGL objects for a layout inside the container the runtime owns: the visible page and a
// footer with the page title, the settings menu button (ADR-0025) and, for layouts with several
// pages, previous/next buttons and a title that opens the page list (ADR-0056).
// Only the visible page exists at any time (memory stays flat on boards without PSRAM).
// Main loop only (LVGL is not thread-safe and is driven by LvglComponent::loop()).

#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <vector>

#include "lvgl.h"
#include "layout_model.h"
#include "widgets.h"

namespace esphome {
namespace esphelm_runtime {

class Renderer {
 public:
  void set_container(lv_obj_t *container) { this->container_ = container; }
  void set_fonts(const Fonts &fonts) { this->fonts_ = fonts; }
  /// Called from the footer buttons (main loop, inside LVGL event handling).
  void set_navigation(std::function<void(int delta)> navigate) { this->navigate_ = std::move(navigate); }
  /// Called from the footer's menu button (main loop, inside LVGL event handling).
  void set_menu(std::function<void()> menu) { this->menu_ = std::move(menu); }
  /// Called from the footer's title on layouts with several pages: the page list (ADR-0056).
  void set_pages(std::function<void()> pages) { this->pages_ = std::move(pages); }

  /// Full-screen status text (no layout, waiting for approval, errors, ...), with the settings menu
  /// button in a corner when `menu` (touch screens), and a QR code above the text when `qr` is not
  /// empty (the setup network, ADR-0026).
  void show_status(const std::string &headline, const std::string &detail, const std::string &footer,
                   esphelm::Theme theme, bool menu = false, const std::string &qr = "");

  /// Build page `index` of `layout`. Returns its widgets, or an empty vector and false (with the
  /// container left empty) if memory runs low.
  bool show_page(const esphelm::Layout &layout, size_t index, const WidgetEnv &env,
                 std::vector<std::unique_ptr<Widget>> &widgets);

  const Fonts &fonts() const { return this->fonts_; }

  /// Show or hide the page footer (page buttons, title, menu button) from the next page built on.
  /// For displays without touch, where the footer's buttons can't be pressed and only costs
  /// height; the page area takes the freed strip.
  void set_footer_visible(bool visible) { this->footer_visible_ = visible; }
  bool footer_visible() const { return this->footer_visible_; }
  /// All sound is off (ADR-0047): the footer shows a crossed-out speaker from the next page built on.
  void set_muted(bool muted) { this->muted_ = muted; }
  bool muted() const { return this->muted_; }

  /// Keep the top `px` of the screen free (the alarm banner), so nothing on the page sits under
  /// it. The page is laid out again, not rebuilt; true if the inset changed (the widgets then
  /// need layout_done() again).
  bool set_top_inset(int32_t px);

 protected:
  void clear_(esphelm::Theme theme);
  void build_footer_(const esphelm::Layout &layout, size_t index, const Colors &colors);
  /// The settings menu button (ADR-0025): three bars, as the fonts have no symbols.
  lv_obj_t *menu_button_(lv_obj_t *parent, int32_t w, int32_t h, const Colors &c, lv_color_t bg);
  /// A crossed-out speaker, `size` px square, drawn in `color` (the footer while muted).
  lv_obj_t *mute_icon_(lv_obj_t *parent, int32_t size, lv_color_t color);

  lv_obj_t *container_{nullptr};
  int32_t top_inset_{0};
  bool footer_visible_{true};
  bool muted_{false};
  Fonts fonts_;
  std::function<void(int)> navigate_;
  std::function<void()> menu_;
  std::function<void()> pages_;
  // LVGL keeps pointers to the grid descriptors, so they must outlive the page.
  std::vector<int32_t> col_dsc_;
  std::vector<int32_t> row_dsc_;
};

}  // namespace esphelm_runtime
}  // namespace esphome

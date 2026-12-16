#include "renderer.h"

#include "esphelm_status_layout.h"
#include "esphome/core/log.h"

#include <algorithm>
#include <cstdlib>

#ifdef USE_ESP32_FRAMEWORK_ESP_IDF
#include <esp_heap_caps.h>
#elif defined(__GLIBC__)
#include <malloc.h>
#endif

namespace esphome {
namespace esphelm_runtime {

static const char *const TAG = "esphelm.render";

// Stop building when free heap drops below this (all allocation capabilities). Leaves room for
// Wi-Fi, SignalK and LVGL redraws; matters on boards without PSRAM.
static const size_t MIN_FREE_HEAP = 32 * 1024;

/// Bytes currently allocated (all heaps), for the per-page memory log.
static size_t heap_used() {
#ifdef USE_ESP32_FRAMEWORK_ESP_IDF
  return heap_caps_get_total_size(MALLOC_CAP_8BIT) - heap_caps_get_free_size(MALLOC_CAP_8BIT);
#elif defined(__GLIBC__)
  return mallinfo2().uordblks;
#else
  return 0;
#endif
}

static bool low_memory() {
#ifdef USE_ESP32_FRAMEWORK_ESP_IDF
  return heap_caps_get_free_size(MALLOC_CAP_8BIT) < MIN_FREE_HEAP;
#else
  return false;
#endif
}

static lv_obj_t *make_label(lv_obj_t *parent, const lv_font_t *font, lv_color_t color, const std::string &text) {
  lv_obj_t *label = lv_label_create(parent);
  if (font != nullptr)
    lv_obj_set_style_text_font(label, font, LV_PART_MAIN);
  lv_obj_set_style_text_color(label, color, LV_PART_MAIN);
  lv_label_set_text(label, text.c_str());
  return label;
}

static void plain(lv_obj_t *obj) {
  lv_obj_remove_style_all(obj);
  lv_obj_remove_flag(obj, LV_OBJ_FLAG_SCROLLABLE);
}

void Renderer::clear_(esphelm::Theme theme) {
  lv_obj_clean(this->container_);
  const Colors c = colors_for(theme);
  lv_obj_set_layout(this->container_, LV_LAYOUT_NONE);
  lv_obj_remove_flag(this->container_, LV_OBJ_FLAG_SCROLLABLE);
  lv_obj_set_style_bg_color(this->container_, c.background, LV_PART_MAIN);
  lv_obj_set_style_bg_opa(this->container_, LV_OPA_COVER, LV_PART_MAIN);
  lv_obj_set_style_border_width(this->container_, 0, LV_PART_MAIN);
  lv_obj_set_style_radius(this->container_, 0, LV_PART_MAIN);
  lv_obj_set_style_pad_all(this->container_, 0, LV_PART_MAIN);
  lv_obj_set_style_pad_top(this->container_, this->top_inset_, LV_PART_MAIN);
  lv_obj_set_style_pad_row(this->container_, 0, LV_PART_MAIN);
}

bool Renderer::set_top_inset(int32_t px) {
  if (px == this->top_inset_)
    return false;
  this->top_inset_ = px;
  if (this->container_ != nullptr) {
    lv_obj_set_style_pad_top(this->container_, px, LV_PART_MAIN);
    lv_obj_update_layout(this->container_);
  }
  return true;
}

void Renderer::show_status(const std::string &headline, const std::string &detail, const std::string &footer,
                           esphelm::Theme theme, bool menu, const std::string &qr) {
  if (this->container_ == nullptr)
    return;
  this->clear_(theme);
  const Colors c = colors_for(theme);
  lv_obj_set_style_pad_all(this->container_, 16, LV_PART_MAIN);
  lv_display_t *disp = lv_display_get_default();
  const int32_t sw = lv_display_get_horizontal_resolution(disp);
  const int32_t sh = lv_display_get_vertical_resolution(disp);
  const esphelm::status_layout::Plan plan = esphelm::status_layout::plan(sw, sh, !qr.empty());

  lv_obj_t *title = make_label(this->container_, this->fonts_.label, c.text, headline);
  lv_obj_set_width(title, lv_pct(100));
  lv_obj_set_style_text_align(title, LV_TEXT_ALIGN_CENTER, LV_PART_MAIN);
  lv_label_set_long_mode(title, LV_LABEL_LONG_MODE_WRAP);
  lv_obj_t *code = nullptr;
  if (qr.empty()) {
    lv_obj_align(title, LV_ALIGN_CENTER, 0, -30);
  } else {
    // The setup network: its QR code (phone cameras join from it), the text below it, or on a
    // wide, short display beside it (see below).
    code = lv_qrcode_create(this->container_);
    lv_qrcode_set_size(code, plan.qr_size);
    lv_color_t dark, light;
    qr_colors(theme, c, dark, light);
    lv_qrcode_set_dark_color(code, dark);
    lv_qrcode_set_light_color(code, light);
    lv_qrcode_set_quiet_zone(code, true);
    lv_qrcode_update(code, qr.data(), qr.size());
    if (!plan.side_by_side) {
      lv_obj_align(code, LV_ALIGN_TOP_MID, 0, sh / 20);
      lv_obj_align_to(title, code, LV_ALIGN_OUT_BOTTOM_MID, 0, 16);
    }
  }

  lv_obj_t *body = make_label(this->container_, this->fonts_.small, c.muted, detail);
  lv_obj_set_width(body, lv_pct(100));
  lv_obj_set_style_text_align(body, LV_TEXT_ALIGN_CENTER, LV_PART_MAIN);
  lv_label_set_long_mode(body, LV_LABEL_LONG_MODE_WRAP);
  if (!plan.side_by_side)
    lv_obj_align_to(body, title, LV_ALIGN_OUT_BOTTOM_MID, 0, 16);

  lv_obj_t *foot = make_label(this->container_, this->fonts_.small, c.muted, footer);
  lv_obj_set_width(foot, lv_pct(100));
  lv_obj_set_style_text_align(foot, LV_TEXT_ALIGN_CENTER, LV_PART_MAIN);
  lv_label_set_long_mode(foot, LV_LABEL_LONG_MODE_WRAP);
  lv_obj_align(foot, LV_ALIGN_BOTTOM_MID, 0, 0);

  if (plan.side_by_side && code != nullptr) {
    // A wide, short display (the 400x300 reflective LCD: code, headline, text and footer stacked
    // need more height than it has): the code on the left, the headline and text in a column
    // beside it, both centred in the space above the footer. If the column still does not fit
    // there, the footer (version and device id, also on the Info tab) is dropped.
    const int32_t pad = 16, gap = 16;
    const int32_t content_h = sh - 2 * pad;
    lv_obj_update_layout(this->container_);
    const int32_t foot_h = lv_obj_get_height(foot);

    lv_obj_t *column = lv_obj_create(this->container_);
    plain(column);
    lv_obj_set_width(column, sw - 2 * pad - plan.qr_size - gap);
    lv_obj_set_height(column, LV_SIZE_CONTENT);
    lv_obj_set_flex_flow(column, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_style_pad_row(column, 12, LV_PART_MAIN);
    lv_obj_set_parent(title, column);
    lv_obj_set_parent(body, column);
    lv_obj_set_style_text_align(title, LV_TEXT_ALIGN_LEFT, LV_PART_MAIN);
    lv_obj_set_style_text_align(body, LV_TEXT_ALIGN_LEFT, LV_PART_MAIN);
    lv_obj_update_layout(column);
    const int32_t column_h = lv_obj_get_height(column);

    int32_t free_h = content_h - foot_h - 8;
    if (column_h > free_h) {
      lv_obj_add_flag(foot, LV_OBJ_FLAG_HIDDEN);
      free_h = content_h;
    }
    // The menu button (touch displays) sits in the top right corner, above the column.
    const int32_t menu_h = menu ? lv_font_get_line_height(this->fonts_.small) * 22 / 10 - 12 + 8 : 0;
    lv_obj_align(code, LV_ALIGN_TOP_LEFT, 0, std::max<int32_t>(0, (free_h - plan.qr_size) / 2));
    lv_obj_align(column, LV_ALIGN_TOP_LEFT, plan.qr_size + gap, std::max<int32_t>(menu_h, (free_h - column_h) / 2));
  }

  if (menu) {
    // As big as the footer's, in the top right corner: the Network tab before any layout is shown.
    const int32_t h = lv_font_get_line_height(this->fonts_.small) * 22 / 10 - 12;
    lv_obj_t *button = this->menu_button_(this->container_, h * 16 / 10, h, c, c.tile);
    lv_obj_add_flag(button, LV_OBJ_FLAG_IGNORE_LAYOUT);
    lv_obj_align(button, LV_ALIGN_TOP_RIGHT, 0, 0);
  }
}

lv_obj_t *Renderer::menu_button_(lv_obj_t *parent, int32_t w, int32_t h, const Colors &c, lv_color_t bg) {
  lv_obj_t *menu = lv_button_create(parent);
  lv_obj_set_size(menu, w, h);
  lv_obj_set_style_bg_color(menu, bg, LV_PART_MAIN);
  lv_obj_set_style_bg_opa(menu, LV_OPA_COVER, LV_PART_MAIN);
  lv_obj_set_style_radius(menu, 10, LV_PART_MAIN);
  lv_obj_set_style_shadow_width(menu, 0, LV_PART_MAIN);
  const int32_t bar_h = std::max<int32_t>(2, h / 14);
  for (int i = -1; i <= 1; i++) {
    lv_obj_t *bar = lv_obj_create(menu);
    plain(bar);
    lv_obj_remove_flag(bar, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_size(bar, h / 2, bar_h);
    lv_obj_set_style_bg_color(bar, c.text, LV_PART_MAIN);
    lv_obj_set_style_bg_opa(bar, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_radius(bar, bar_h / 2, LV_PART_MAIN);
    lv_obj_align(bar, LV_ALIGN_CENTER, 0, i * h / 7);
  }
  lv_obj_add_event_cb(
      menu,
      [](lv_event_t *e) {
        auto *self = static_cast<Renderer *>(lv_event_get_user_data(e));
        if (self->menu_)
          self->menu_();
      },
      LV_EVENT_CLICKED, this);
  return menu;
}

lv_obj_t *Renderer::mute_icon_(lv_obj_t *parent, int32_t size, lv_color_t color) {
  lv_obj_t *icon = lv_obj_create(parent);
  plain(icon);
  lv_obj_remove_flag(icon, LV_OBJ_FLAG_CLICKABLE);
  lv_obj_set_size(icon, size, size);
  lv_obj_set_style_line_color(icon, color, LV_PART_MAIN);  // carries the colour to the callback
  lv_obj_add_event_cb(
      icon,
      [](lv_event_t *e) {
        auto *obj = static_cast<lv_obj_t *>(lv_event_get_current_target(e));
        lv_layer_t *layer = lv_event_get_layer(e);
        lv_area_t a;
        lv_obj_get_coords(obj, &a);
        const lv_color_t col = lv_obj_get_style_line_color(obj, LV_PART_MAIN);
        const float s = static_cast<float>(lv_area_get_width(&a));
        const auto pt = [&](float x, float y) {
          return lv_point_precise_t{static_cast<lv_value_precise_t>(a.x1 + x * s),
                                    static_cast<lv_value_precise_t>(a.y1 + y * s)};
        };
        // The speaker: a box and its cone, two triangles each, on the left 55 %.
        lv_draw_triangle_dsc_t t;
        lv_draw_triangle_dsc_init(&t);
        t.color = col;
        t.opa = LV_OPA_COVER;
        const lv_point_precise_t quads[2][4] = {
            {pt(0.05f, 0.36f), pt(0.22f, 0.36f), pt(0.22f, 0.64f), pt(0.05f, 0.64f)},
            {pt(0.22f, 0.36f), pt(0.50f, 0.12f), pt(0.50f, 0.88f), pt(0.22f, 0.64f)},
        };
        for (const auto &q : quads) {
          t.p[0] = q[0];
          t.p[1] = q[1];
          t.p[2] = q[2];
          lv_draw_triangle(layer, &t);
          t.p[1] = q[2];
          t.p[2] = q[3];
          lv_draw_triangle(layer, &t);
        }
        // The cross, on the right.
        lv_draw_line_dsc_t l;
        lv_draw_line_dsc_init(&l);
        l.color = col;
        l.width = std::max<int32_t>(2, static_cast<int32_t>(s / 10));
        l.round_start = l.round_end = 1;
        l.p1 = pt(0.62f, 0.34f);
        l.p2 = pt(0.94f, 0.66f);
        lv_draw_line(layer, &l);
        l.p1 = pt(0.94f, 0.34f);
        l.p2 = pt(0.62f, 0.66f);
        lv_draw_line(layer, &l);
      },
      LV_EVENT_DRAW_MAIN, nullptr);
  return icon;
}

void Renderer::build_footer_(const esphelm::Layout &layout, size_t index, const Colors &c) {
  lv_obj_t *footer = lv_obj_create(this->container_);
  plain(footer);
  const int32_t h = lv_font_get_line_height(this->fonts_.small) * 22 / 10;
  lv_obj_set_size(footer, lv_pct(100), h);
  lv_obj_set_style_bg_color(footer, c.tile, LV_PART_MAIN);
  lv_obj_set_style_bg_opa(footer, LV_OPA_COVER, LV_PART_MAIN);
  lv_obj_set_style_pad_hor(footer, 8, LV_PART_MAIN);
  lv_obj_set_style_pad_ver(footer, 6, LV_PART_MAIN);

  const auto make_button = [&](const char *text, intptr_t delta, lv_align_t align, bool enabled) {
    lv_obj_t *btn = lv_button_create(footer);
    lv_obj_set_size(btn, h * 16 / 10, lv_pct(100));
    lv_obj_align(btn, align, 0, 0);
    lv_obj_set_style_bg_color(btn, c.background, LV_PART_MAIN);
    lv_obj_set_style_bg_opa(btn, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_radius(btn, 10, LV_PART_MAIN);
    lv_obj_set_style_shadow_width(btn, 0, LV_PART_MAIN);
    // The default theme recolours disabled buttons grey, far too bright at night.
    lv_obj_set_style_recolor_opa(btn, LV_OPA_TRANSP, LV_STATE_DISABLED);
    lv_obj_t *label = make_label(btn, this->fonts_.label, enabled ? c.text : c.muted, text);
    lv_obj_center(label);
    if (!enabled) {
      lv_obj_add_state(btn, LV_STATE_DISABLED);
      return;
    }
    // The page step (+1 / -1) rides along as the button's user data.
    lv_obj_set_user_data(btn, reinterpret_cast<void *>(delta));
    lv_obj_add_event_cb(
        btn,
        [](lv_event_t *e) {
          auto *self = static_cast<Renderer *>(lv_event_get_user_data(e));
          auto *target = static_cast<lv_obj_t *>(lv_event_get_current_target(e));
          const int step = reinterpret_cast<intptr_t>(lv_obj_get_user_data(target)) > 0 ? 1 : -1;
          if (self->navigate_)
            self->navigate_(step);
        },
        LV_EVENT_CLICKED, this);
  };
  const bool pages = layout.pages.size() > 1;
  const int32_t btn_w = h * 16 / 10;
  if (pages) {
    make_button("<", -1, LV_ALIGN_LEFT_MID, index > 0);
    make_button(">", +1, LV_ALIGN_RIGHT_MID, index + 1 < layout.pages.size());
  }

  // The settings menu (ADR-0025), left of ">".
  lv_obj_t *menu = this->menu_button_(footer, btn_w, h, c, c.background);
  lv_obj_set_height(menu, lv_pct(100));
  lv_obj_align(menu, LV_ALIGN_RIGHT_MID, pages ? -(btn_w + 8) : 0, 0);

  // All sound off (ADR-0047): a crossed-out speaker left of the menu button, in the warn colour.
  const int32_t icon = this->muted_ ? (h - 12) * 6 / 10 : 0;
  if (this->muted_) {
    lv_obj_t *mute = this->mute_icon_(footer, icon, c.zone[static_cast<int>(esphelm::ZoneState::WARN)]);
    lv_obj_align(mute, LV_ALIGN_RIGHT_MID, -((pages ? 2 * btn_w + 16 : btn_w + 8) + 6), 0);
  }

  const esphelm::Page &page = layout.pages[index];
  std::string title = page.title.empty() ? page.id : page.title;
  if (pages)
    title += "   " + std::to_string(index + 1) + "/" + std::to_string(layout.pages.size());
  // One line, centred between "<" and the menu button (on a single page: on the screen).
  const int32_t pad = 8;  // the footer's
  const int32_t screen_w = lv_display_get_horizontal_resolution(lv_display_get_default());
  const int32_t left = btn_w + 8;
  const int32_t right = (pages ? 2 * btn_w + 16 : btn_w + 8) + (icon > 0 ? icon + 12 : 0);
  const int32_t space = std::max<int32_t>(btn_w, screen_w - 2 * pad - left - right);
  lv_obj_t *parent = footer;
  if (pages) {
    // The title opens the page list (ADR-0056): an invisible target the height of the footer's
    // buttons, so the footer looks as before.
    parent = lv_obj_create(footer);
    plain(parent);
    lv_obj_set_size(parent, space, lv_pct(100));
    lv_obj_align(parent, LV_ALIGN_LEFT_MID, left, 0);
    lv_obj_add_flag(parent, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_add_event_cb(
        parent,
        [](lv_event_t *e) {
          auto *self = static_cast<Renderer *>(lv_event_get_user_data(e));
          if (self->pages_)
            self->pages_();
        },
        LV_EVENT_CLICKED, this);
  }
  lv_obj_t *label = make_label(parent, this->fonts_.small, c.text, title);
  lv_obj_set_size(label, space, lv_font_get_line_height(this->fonts_.small));
  lv_label_set_long_mode(label, LV_LABEL_LONG_MODE_DOTS);
  lv_obj_set_style_text_align(label, LV_TEXT_ALIGN_CENTER, LV_PART_MAIN);
  if (pages)
    lv_obj_center(label);
  else
    lv_obj_align(label, LV_ALIGN_LEFT_MID, left, 0);
}

bool Renderer::show_page(const esphelm::Layout &layout, size_t index, const WidgetEnv &env,
                         std::vector<std::unique_ptr<Widget>> &widgets) {
  if (this->container_ == nullptr || index >= layout.pages.size())
    return false;
  // Delete the LVGL objects first, then the widgets that referred to them.
  this->clear_(layout.theme);
  widgets.clear();
  const esphelm::Page &page = layout.pages[index];

  lv_obj_set_flex_flow(this->container_, LV_FLEX_FLOW_COLUMN);
  lv_obj_set_layout(this->container_, LV_LAYOUT_FLEX);
  lv_obj_t *area = lv_obj_create(this->container_);
  plain(area);
  lv_obj_set_width(area, lv_pct(100));
  lv_obj_set_flex_grow(area, 1);
  lv_obj_set_style_pad_all(area, 8, LV_PART_MAIN);
  if (this->footer_visible_)
    this->build_footer_(layout, index, env.colors);

  const size_t used_before = heap_used();
  lv_obj_set_style_pad_row(area, 8, LV_PART_MAIN);
  lv_obj_set_style_pad_column(area, 8, LV_PART_MAIN);
  this->col_dsc_.assign(page.cols, LV_GRID_FR(1));
  this->col_dsc_.push_back(LV_GRID_TEMPLATE_LAST);
  this->row_dsc_.assign(page.rows, LV_GRID_FR(1));
  this->row_dsc_.push_back(LV_GRID_TEMPLATE_LAST);
  lv_obj_set_grid_dsc_array(area, this->col_dsc_.data(), this->row_dsc_.data());
  lv_obj_set_layout(area, LV_LAYOUT_GRID);
  for (size_t i = 0; i < page.tiles.size(); i++) {
    if (low_memory()) {
      ESP_LOGE(TAG, "Low memory after %u of %u tiles; not showing this page", (unsigned) i,
               (unsigned) page.tiles.size());
      this->clear_(layout.theme);
      widgets.clear();
      return false;
    }
    const esphelm::Tile &tile = page.tiles[i];
#ifdef USE_HOST
    // Test hook (SDL e2e of the boot guard): crash while building this tile, as a renderer bug would.
    const char *crash_on = std::getenv("ESPHELM_TEST_CRASH_ON");
    if (crash_on != nullptr && tile.id == crash_on) {
      ESP_LOGE(TAG, "ESPHELM_TEST_CRASH_ON: crashing at tile %s", tile.id.c_str());
      std::abort();
    }
#endif
    lv_obj_t *cell = lv_obj_create(area);
    lv_obj_set_grid_cell(cell, LV_GRID_ALIGN_STRETCH, tile.x, tile.w, LV_GRID_ALIGN_STRETCH, tile.y, tile.h);
    widgets.push_back(make_tile_widget(cell, tile, env));
  }
  lv_obj_update_layout(this->container_);
  for (auto &w : widgets)
    w->layout_done();
  const size_t used = heap_used() - used_before;
  ESP_LOGD(TAG, "Page %u/%u \"%s\": %u widgets, %u bytes of LVGL objects", (unsigned) index + 1,
           (unsigned) layout.pages.size(), page.id.c_str(), (unsigned) widgets.size(), (unsigned) used);
  return true;
}

}  // namespace esphelm_runtime
}  // namespace esphome

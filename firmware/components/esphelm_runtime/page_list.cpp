#include "page_list.h"

#include <algorithm>
#include <cstdlib>

#include "esphome/core/log.h"

namespace esphome {
namespace esphelm_runtime {

static const char *const TAG = "esphelm.pages";

static lv_obj_t *button(lv_obj_t *parent, lv_color_t bg, int32_t w, int32_t h) {
  lv_obj_t *b = lv_button_create(parent);
  lv_obj_set_size(b, w, h);
  lv_obj_set_style_bg_color(b, bg, LV_PART_MAIN);
  lv_obj_set_style_bg_opa(b, LV_OPA_COVER, LV_PART_MAIN);
  lv_obj_set_style_radius(b, 10, LV_PART_MAIN);
  lv_obj_set_style_shadow_width(b, 0, LV_PART_MAIN);
  return b;
}

static lv_obj_t *label(lv_obj_t *parent, const lv_font_t *font, lv_color_t color, const char *text) {
  lv_obj_t *l = lv_label_create(parent);
  lv_obj_set_style_text_font(l, font, LV_PART_MAIN);
  lv_obj_set_style_text_color(l, color, LV_PART_MAIN);
  lv_label_set_text(l, text);
  return l;
}

void PageList::open(const esphelm::Layout &layout, size_t current, esphelm::Theme theme, int32_t top) {
  this->close();
  this->titles_.clear();
  this->titles_.reserve(layout.pages.size());
  for (size_t i = 0; i < layout.pages.size(); i++) {
    const esphelm::Page &p = layout.pages[i];
    this->titles_.push_back(std::to_string(i + 1) + "  " + (p.title.empty() ? p.id : p.title));
  }
  this->current_ = current;
  this->theme_ = theme;
  this->top_ = top;
  this->pending_close_ = false;
  this->pending_page_ = this->chosen_ = -1;
  this->build_();
  ESP_LOGI(TAG, "Page list opened (%u pages)", (unsigned) this->titles_.size());
}

void PageList::close() {
  if (this->root_ == nullptr)
    return;
  lv_obj_delete(this->root_);
  this->root_ = nullptr;
  this->titles_.clear();
  this->titles_.shrink_to_fit();
}

void PageList::tap(const std::string &part) {
  if (this->root_ == nullptr)
    return;
  if (part == "close") {
    this->pending_close_ = true;
  } else if (part.compare(0, 5, "page=") == 0) {
    char *end = nullptr;
    const long n = std::strtol(part.c_str() + 5, &end, 10);
    if (end != part.c_str() + 5 && *end == '\0' && n >= 0 && n < static_cast<long>(this->titles_.size()))
      this->pending_page_ = static_cast<int>(n);
    else
      ESP_LOGW(TAG, "tap: no page \"%s\"", part.c_str() + 5);
  }
}

bool PageList::tick(esphelm::Theme theme, int32_t top) {
  if (this->root_ == nullptr)
    return false;
  if (this->pending_page_ >= 0) {
    this->chosen_ = this->pending_page_;
    this->pending_page_ = -1;
    this->close();
    return false;
  }
  if (this->pending_close_) {
    this->pending_close_ = false;
    this->close();
    ESP_LOGI(TAG, "Page list closed");
    return false;
  }
  if (theme == this->theme_ && top == this->top_)
    return false;
  this->theme_ = theme;
  this->top_ = top;
  lv_obj_delete(this->root_);
  this->root_ = nullptr;
  this->build_();
  return true;
}

bool PageList::take_page(int &index) {
  if (this->chosen_ < 0)
    return false;
  index = this->chosen_;
  this->chosen_ = -1;
  return true;
}

void PageList::build_() {
  const Colors c = colors_for(this->theme_);
  lv_display_t *disp = lv_display_get_default();
  const int32_t sw = lv_display_get_horizontal_resolution(disp);
  const int32_t sh = lv_display_get_vertical_resolution(disp);
  const int32_t pad = sw >= 600 ? 16 : 12;
  const int32_t gap = sw >= 600 ? 16 : 8;
  const int32_t inner_w = sw - 2 * pad;
  const lv_font_t *big = this->fonts_.label;
  const int32_t btn_h = std::max<int32_t>(48, lv_font_get_line_height(big) + 16);

  // The whole screen below the banner; clickable, so taps beside the rows do nothing.
  this->root_ = lv_obj_create(lv_layer_top());
  lv_obj_remove_style_all(this->root_);
  lv_obj_remove_flag(this->root_, LV_OBJ_FLAG_SCROLLABLE);
  lv_obj_add_flag(this->root_, LV_OBJ_FLAG_CLICKABLE);
  lv_obj_set_style_bg_color(this->root_, c.background, LV_PART_MAIN);
  lv_obj_set_style_bg_opa(this->root_, LV_OPA_COVER, LV_PART_MAIN);
  lv_obj_set_style_pad_all(this->root_, pad, LV_PART_MAIN);
  lv_obj_set_pos(this->root_, 0, this->top_);
  lv_obj_set_size(this->root_, sw, sh - this->top_);

  // The part a button reports rides along as its user data: -1 close, else the page.
  const auto on_tap = [this](lv_obj_t *obj, intptr_t part) {
    lv_obj_set_user_data(obj, reinterpret_cast<void *>(part));
    lv_obj_add_event_cb(
        obj,
        [](lv_event_t *e) {
          auto *self = static_cast<PageList *>(lv_event_get_user_data(e));
          auto *target = static_cast<lv_obj_t *>(lv_event_get_current_target(e));
          const intptr_t n = reinterpret_cast<intptr_t>(lv_obj_get_user_data(target));
          self->tap(n < 0 ? std::string("close") : "page=" + std::to_string(n));
        },
        LV_EVENT_CLICKED, this);
  };

  // Header: the heading, and the close button.
  lv_obj_t *heading = label(this->root_, big, c.text, "Pages");
  lv_obj_align(heading, LV_ALIGN_TOP_LEFT, 0, (btn_h - lv_font_get_line_height(big)) / 2);
  lv_obj_t *close = button(this->root_, c.tile, btn_h, btn_h);
  lv_obj_set_style_border_color(close, c.text, LV_PART_MAIN);
  lv_obj_align(close, LV_ALIGN_TOP_RIGHT, 0, 0);
  lv_obj_center(label(close, big, c.text, "X"));
  on_tap(close, -1);

  // The rows; they scroll when they don't fit.
  lv_obj_t *body = lv_obj_create(this->root_);
  lv_obj_remove_style_all(body);
  lv_obj_set_pos(body, 0, btn_h + gap);
  lv_obj_set_size(body, inner_w, sh - this->top_ - 2 * pad - btn_h - gap);
  lv_obj_set_scroll_dir(body, LV_DIR_VER);
  lv_obj_set_scrollbar_mode(body, LV_SCROLLBAR_MODE_OFF);
  lv_obj_set_flex_flow(body, LV_FLEX_FLOW_COLUMN);
  lv_obj_set_style_pad_row(body, 8, LV_PART_MAIN);
  lv_obj_t *shown = nullptr;
  for (size_t i = 0; i < this->titles_.size(); i++) {
    const bool on = i == this->current_;
    lv_obj_t *row = button(body, on ? c.accent : c.tile, inner_w, btn_h);
    lv_obj_t *text = label(row, big, on ? c.background : c.text, this->titles_[i].c_str());
    // One line, cut with dots: the row's own padding off, 16 px each side.
    lv_obj_set_style_pad_all(row, 0, LV_PART_MAIN);
    lv_label_set_long_mode(text, LV_LABEL_LONG_MODE_DOTS);
    lv_obj_set_size(text, inner_w - 32, lv_font_get_line_height(big));
    lv_obj_align(text, LV_ALIGN_LEFT_MID, 16, 0);
    on_tap(row, static_cast<intptr_t>(i));
    if (on)
      shown = row;
  }
  if (shown != nullptr) {
    lv_obj_update_layout(this->root_);
    lv_obj_scroll_to_view(shown, LV_ANIM_OFF);
  }
}

}  // namespace esphelm_runtime
}  // namespace esphome
